import {
    AudioListener,
    AudioSource,
    Collider,
    DECAL_CHANNELS,
    Decal,
    DirectionalLightV2,
    EntityTypes,
    type ICharacterControllerOptions,
    type IDecalMaterial,
    type IGameObject,
    type IMaterial,
    type IScene,
    type TColliderShape,
    PerspectiveCamera,
    PointLight,
    RigidBody,
    SpotLight,
    ScriptComponent,
    WheezyGLBLoader,
} from '@wheezy/engine'
import { vec3, vec4, type Vec3, type Vec4 } from 'wgpu-matrix'
import { CharacterController } from '../gameplay/CharacterController'
import { createPrimitiveMesh } from '../primitives'
import { scriptPropertyDefaults } from '../scripting/ScriptLibrary'
import { type DocumentBindings, type IDecalAssetRefs } from './bindings'
import {
    type IAnimatorComponentJson,
    type IAudioListenerComponentJson,
    type IAudioSourceComponentJson,
    type ICharacterControllerComponentJson,
    type IColliderComponentJson,
    type IDecalComponentJson,
    type IDecalMaterialJson,
    type IDirectionalLightComponentJson,
    type IPointLightComponentJson,
    type IPrimitiveComponentJson,
    type ISpotLightComponentJson,
    type ICameraComponentJson,
    type IModelComponentJson,
    type IMaterialOverrideJson,
    type IRigidBodyComponentJson,
    type IScriptComponentJson,
    type TColliderShapeJson,
    type TComponentJson,
    type TVec3Json,
    type TVec4Json,
} from './types'

/**
 * The component descriptor logic: `applyComponent` instantiates one document
 * component onto a live node, `serializeComponents` reads a live node back
 * into document JSON (canonical order: model, camera, listener, rigidBody,
 * colliders, decals, lights, animator, controller, sources, scripts —
 * diff-stable).
 *
 * Components whose authored state is not fully recoverable from the live
 * object (animator playback config, controller options) round-trip through
 * the DocumentBindings settings store, written at apply time.
 */

export interface IApplyContext {
    scene: IScene
    node: IGameObject
    bindings: DocumentBindings
    /** prefix for relative asset paths ('/project/' in the editor dev server) */
    assetBase: string
}

const vec3ToTuple = (value: Vec3): TVec3Json => [
    value[0]!,
    value[1]!,
    value[2]!,
]

const vec4ToTuple = (value: Vec4): TVec4Json => [
    value[0]!,
    value[1]!,
    value[2]!,
    value[3]!,
]

function materialToJson(material: IMaterial): IMaterialOverrideJson {
    return {
        baseColor: vec3ToTuple(material.baseColorFactor as unknown as Vec3),
        metallic: material.metallicFactor,
        roughness: material.roughnessFactor,
    }
}

const materialKey = (material: IMaterial) => material.sourceId

function applyMaterialOverride(
    material: IMaterial,
    override: IMaterialOverrideJson
) {
    material.baseColorFactor = vec4.create(
        override.baseColor[0],
        override.baseColor[1],
        override.baseColor[2],
        material.baseColorFactor[3] ?? 1
    )
    material.metallicFactor = override.metallic
    material.roughnessFactor = override.roughness
}

function walkModelMeshes(
    scene: IScene,
    root: IGameObject,
    visit: (material: IMaterial) => void
) {
    const walk = (gameObject: IGameObject) => {
        for (const mesh of gameObject.getComponents(EntityTypes.mesh)) {
            visit(mesh.material)
        }
        const path = scene.objectManager.getObjectPath(gameObject)
        const content = path
            ? scene.objectManager.sceneTree.getNodeContentAt(path)
            : null
        content?.children?.forEach((child) => walk(child.gameObject))
    }
    walk(root)
}

function jsonToShape(json: TColliderShapeJson): TColliderShape {
    switch (json.type) {
        case 'box':
            return {
                type: 'box',
                halfExtents: vec3.create(
                    json.halfExtents[0],
                    json.halfExtents[1],
                    json.halfExtents[2]
                ),
            }
        case 'sphere':
            return { type: 'sphere', radius: json.radius }
        case 'capsule':
            return {
                type: 'capsule',
                halfHeight: json.halfHeight,
                radius: json.radius,
            }
        case 'cylinder':
            return {
                type: 'cylinder',
                halfHeight: json.halfHeight,
                radius: json.radius,
            }
        case 'convexHull':
            return { type: 'convexHull', points: new Float32Array(json.points) }
        case 'trimesh':
            return {
                type: 'trimesh',
                vertices: new Float32Array(json.vertices),
                indices: new Uint32Array(json.indices),
            }
    }
}

function shapeToJson(shape: TColliderShape): TColliderShapeJson {
    switch (shape.type) {
        case 'box':
            return { type: 'box', halfExtents: vec3ToTuple(shape.halfExtents) }
        case 'sphere':
            return { type: 'sphere', radius: shape.radius }
        case 'capsule':
            return {
                type: 'capsule',
                halfHeight: shape.halfHeight,
                radius: shape.radius,
            }
        case 'cylinder':
            return {
                type: 'cylinder',
                halfHeight: shape.halfHeight,
                radius: shape.radius,
            }
        case 'convexHull':
            return { type: 'convexHull', points: Array.from(shape.points) }
        case 'trimesh':
            return {
                type: 'trimesh',
                vertices: Array.from(shape.vertices),
                indices: Array.from(shape.indices),
            }
    }
}

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/**
 * Canonical key for a decal material: identical refs and factors share one set
 * of GPU textures, so painting twenty decals with the same maps uploads once.
 */
function decalMaterialKey(json: IDecalMaterialJson): string {
    return JSON.stringify([
        json.baseColor ?? null,
        json.normal ?? null,
        json.metallicRoughness ?? null,
        json.emission ?? null,
        json.baseColorFactor ?? null,
        json.emissiveFactor ?? null,
        json.metallic ?? 0,
        json.roughness ?? 1,
        json.occlusion ?? 1,
        json.normalScale ?? 1,
        json.affectsOrm ?? false,
    ])
}

async function loadImageAsset(
    assetId: string | undefined,
    context: IApplyContext,
    channel: string
): Promise<ImageBitmap | undefined> {
    if (!assetId) {
        return undefined
    }
    const asset = context.bindings.assets.get(assetId)
    if (!asset || asset.kind !== 'image') {
        throw new Error(
            `wheezy editor: decal ${channel} references unknown image asset '${assetId}'`
        )
    }
    const url = new URL(context.assetBase + asset.path, document.baseURI).href
    const cached = context.bindings.imageCache.get(url)
    if (cached) {
        return cached
    }
    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(
            `wheezy editor: failed to load decal image '${asset.path}' (HTTP ${response.status})`
        )
    }
    const bitmap = await createImageBitmap(await response.blob())
    context.bindings.imageCache.set(url, bitmap)
    return bitmap
}

/**
 * Resolves a document decal material into a live, GPU-uploaded one. Materials
 * with identical refs and factors share one upload, so repainting a surface
 * with the same maps costs nothing. Exported for the inspector's texture-slot
 * pickers, which rebuild a material when the user swaps one map.
 */
export async function resolveDecalMaterial(
    json: IDecalMaterialJson,
    context: IApplyContext
): Promise<IDecalMaterial> {
    const key = decalMaterialKey(json)
    const cached = context.bindings.decalMaterials.get(key)
    if (cached) {
        return cached
    }
    const [baseColor, normal, metallicRoughness, emission] = await Promise.all([
        loadImageAsset(json.baseColor, context, 'base color'),
        loadImageAsset(json.normal, context, 'normal'),
        loadImageAsset(json.metallicRoughness, context, 'roughness'),
        loadImageAsset(json.emission, context, 'emission'),
    ])
    const material = await context.scene.decals.createMaterial({
        baseColor,
        normal,
        metallicRoughness,
        emission,
        baseColorFactor: json.baseColorFactor
            ? vec4.create(...json.baseColorFactor)
            : undefined,
        emissiveFactor: json.emissiveFactor
            ? vec3.create(...json.emissiveFactor)
            : undefined,
        metallic: json.metallic,
        roughness: json.roughness,
        occlusion: json.occlusion,
        normalScale: json.normalScale,
        affectsOrm: json.affectsOrm,
    })
    context.bindings.decalMaterials.set(key, material)
    return material
}

/**
 * Reads a live decal material back into document JSON. `refs` supplies the
 * image asset ids, which the live material does not retain (it holds GPU
 * textures only).
 */
export function decalMaterialToJson(
    material: IDecalMaterial,
    refs: IDecalAssetRefs
): IDecalMaterialJson {
    // `affectsOrm` is not stored on the live material — it is exactly the case
    // where the ORM channel writes without an ORM texture behind it
    const affectsOrm =
        (material.channels & DECAL_CHANNELS.orm) !== 0 &&
        refs.metallicRoughness === undefined
    return {
        ...(refs.baseColor ? { baseColor: refs.baseColor } : {}),
        ...(refs.normal ? { normal: refs.normal } : {}),
        ...(refs.metallicRoughness
            ? { metallicRoughness: refs.metallicRoughness }
            : {}),
        ...(refs.emission ? { emission: refs.emission } : {}),
        baseColorFactor: vec4ToTuple(material.baseColorFactor),
        emissiveFactor: vec3ToTuple(material.emissiveFactor),
        metallic: material.metallic,
        roughness: material.roughness,
        occlusion: material.occlusion,
        normalScale: material.normalScale,
        ...(affectsOrm ? { affectsOrm: true } : {}),
    }
}

export async function applyComponent(
    json: TComponentJson,
    context: IApplyContext
): Promise<void> {
    const { scene, node, bindings } = context
    switch (json.type) {
        case 'model': {
            const asset = bindings.assets.get(json.asset)
            if (!asset || asset.kind !== 'glb') {
                throw new Error(
                    `wheezy editor: model component references unknown glb asset '${json.asset}'`
                )
            }
            const cacheKey = new URL(
                context.assetBase + asset.path,
                document.baseURI
            ).href
            let preload = bindings.glbCache.get(cacheKey)
            if (!preload) {
                preload = await WheezyGLBLoader.loadFromUrl(cacheKey)
                bindings.glbCache.set(cacheKey, preload)
            }
            // material factors bake into the GPU params on first draw — they
            // must be set on the preload data BEFORE uploadModel
            if (
                asset.metallicFactor !== undefined ||
                asset.roughnessFactor !== undefined
            ) {
                for (const material of preload.materials.values()) {
                    if (asset.metallicFactor !== undefined) {
                        material.metallicFactor = asset.metallicFactor
                    }
                    if (asset.roughnessFactor !== undefined) {
                        material.roughnessFactor = asset.roughnessFactor
                    }
                }
            }
            const root = await scene.uploadModel({ modelData: preload })
            scene.objectManager.reparentObject(root, node)
            if (json.materials) {
                walkModelMeshes(scene, root, (material) => {
                    const key = materialKey(material)
                    const override = key ? json.materials?.[key] : undefined
                    if (override) {
                        applyMaterialOverride(material, override)
                    }
                })
            }
            bindings.setModelAsset(node, json.asset, root)
            markSubtreeAssetOwned(scene, root, bindings)
            return
        }
        case 'primitive': {
            const mesh = createPrimitiveMesh(node, scene, json.kind)
            if (json.material) {
                applyMaterialOverride(mesh.material, json.material)
            }
            // the mesh component itself is not serialized — the primitive
            // setting re-creates it deterministically on load/undo
            bindings.setSetting(node.id, json)
            return
        }
        case 'directionalLight': {
            scene.directionalLights.push(
                new DirectionalLightV2({
                    parent: node,
                    color: vec3.create(...json.color),
                    intensity: json.intensity,
                    direction: vec3.create(...json.direction),
                })
            )
            return
        }
        case 'pointLight': {
            scene.pointLights.push(
                new PointLight({
                    parent: node,
                    color: vec3.create(...json.color),
                    intensity: json.intensity,
                    position: vec3.create(...json.position),
                    attenuationConstant: json.attenuationConstant,
                    attenuationLinear: json.attenuationLinear,
                    attenuationExponential: json.attenuationExponential,
                })
            )
            return
        }
        case 'spotLight': {
            scene.spotLights.push(
                new SpotLight({
                    parent: node,
                    color: vec3.create(...json.color),
                    intensity: json.intensity,
                    position: vec3.create(...json.position),
                    direction: vec3.create(...json.direction),
                    cutoff: json.cutoff,
                    attenuationConstant: json.attenuationConstant,
                    attenuationLinear: json.attenuationLinear,
                    attenuationExponential: json.attenuationExponential,
                })
            )
            return
        }
        case 'camera': {
            if (!(node instanceof PerspectiveCamera)) {
                throw new Error(
                    `wheezy editor: camera component on non-camera node '${node.name}'`
                )
            }
            node.fov = json.fov
            if (json.active) {
                bindings.setActiveCamera(node)
            }
            return
        }
        case 'rigidBody': {
            new RigidBody(node, scene.physics, { type: json.bodyType })
            return
        }
        case 'collider': {
            new Collider(node, scene.physics, {
                shape: jsonToShape(json.shape),
                offset: vec3.create(...json.offset),
                layers: {
                    membership: json.layers.membership,
                    filter: json.layers.filter,
                },
                density: json.density,
            })
            return
        }
        case 'decal': {
            const material = await resolveDecalMaterial(json.material, context)
            const decal = new Decal(node, scene.decals, {
                material,
                position: vec3.create(...json.position),
                normal: vec3.create(...json.normal),
                // the document authors degrees; the live component is radians
                roll: json.roll * DEG_TO_RAD,
                size: vec3.create(...json.size),
                opacity: json.opacity,
                lifetime: json.lifetime,
                fadeTime: json.fadeTime,
                priority: json.priority,
                angleFade: json.angleFade,
            })
            // asset ids are not recoverable from the live material (it holds
            // GPU textures), so they round-trip through the bindings
            bindings.setDecalAssets(decal.id, {
                baseColor: json.material.baseColor,
                normal: json.material.normal,
                metallicRoughness: json.material.metallicRoughness,
                emission: json.material.emission,
            })
            return
        }
        case 'animator': {
            bindings.setSetting(node.id, json)
            const root = bindings.modelRootOf(node.id)
            const animator = root?.animator ?? node.animator
            if (animator && json.defaultClip) {
                animator.play(json.defaultClip, {
                    loop: json.loop ?? true,
                    speed: json.speed ?? 1,
                    fade: json.fade,
                })
            } else if (json.defaultClip && !animator) {
                console.warn(
                    `wheezy editor: animator defaultClip '${json.defaultClip}' on node '${node.name}' without an animator (is its model component listed first?)`
                )
            }
            return
        }
        case 'audioListener': {
            new AudioListener(node, scene.audio, { enabled: json.enabled })
            return
        }
        case 'audioSource': {
            const asset = json.asset
                ? bindings.assets.get(json.asset)
                : undefined
            if (json.asset && (!asset || asset.kind !== 'audio')) {
                throw new Error(
                    `wheezy editor: audio source references unknown audio asset '${json.asset}'`
                )
            }
            const audioAsset = asset?.kind === 'audio' ? asset : undefined
            const clip = audioAsset
                ? await scene.audio.loadClip(
                      context.assetBase + audioAsset.path
                  )
                : null
            const source = new AudioSource(node, scene.audio, {
                clip,
                enabled: json.enabled,
                playOnAwake: json.playOnAwake,
                spatial: json.spatial,
                loop: json.loop,
                volume: json.volume,
                muted: json.muted,
                playbackRate: json.playbackRate,
                panningModel: json.panningModel,
                distanceModel: json.distanceModel,
                refDistance: json.refDistance,
                maxDistance: json.maxDistance,
                rolloffFactor: json.rolloffFactor,
                coneInnerAngle: json.coneInnerAngle,
                coneOuterAngle: json.coneOuterAngle,
                coneOuterGain: json.coneOuterGain,
            })
            if (json.asset) {
                bindings.setAudioAsset(source.id, json.asset)
            }
            return
        }
        case 'script': {
            const asset = bindings.assets.get(json.asset)
            if (!asset || asset.kind !== 'script') {
                throw new Error(
                    `wheezy editor: script component references unknown script asset '${json.asset}'`
                )
            }
            const definition = await bindings.scriptLibrary.load(
                json.asset,
                asset,
                context.assetBase
            )
            new ScriptComponent(node, scene.scripts, definition, {
                asset: json.asset,
                persistenceId: json.cid ?? crypto.randomUUID(),
                enabled: json.enabled ?? true,
                properties: {
                    ...scriptPropertyDefaults(definition),
                    ...(json.properties ?? {}),
                },
                resolveNode: (nodeId) => bindings.gameObjectByNodeId(nodeId),
            })
            return
        }
        case 'characterController': {
            const options: ICharacterControllerOptions = {
                offset: json.offset,
                autostep: json.autostep,
                maxSlopeClimbAngle: json.maxSlopeClimbAngle,
                minSlopeSlideAngle: json.minSlopeSlideAngle,
                snapToGround: json.snapToGround,
                applyImpulsesToDynamicBodies: json.applyImpulsesToDynamicBodies,
            }
            const controller = new CharacterController(
                node,
                scene.physics,
                options
            )
            bindings.setController(node.id, controller)
            bindings.setSetting(node.id, json)
            return
        }
    }
}

/** records every upload-created descendant so the serializer skips them */
function markSubtreeAssetOwned(
    scene: IScene,
    root: IGameObject,
    bindings: DocumentBindings
) {
    const mark = (gameObject: IGameObject) => {
        bindings.markAssetOwned(gameObject)
        const path = scene.objectManager.getObjectPath(gameObject)
        const content = path
            ? scene.objectManager.sceneTree.getNodeContentAt(path)
            : null
        content?.children?.forEach((child) => mark(child.gameObject))
    }
    mark(root)
}

export function serializeComponents(
    gameObject: IGameObject,
    bindings: DocumentBindings,
    scene: IScene
): TComponentJson[] {
    const out: TComponentJson[] = []

    const primitive = bindings.settingOf(gameObject.id, 'primitive')
    if (primitive) {
        const mesh = gameObject.getComponent(EntityTypes.mesh)
        out.push({
            ...(primitive as IPrimitiveComponentJson),
            ...(mesh ? { material: materialToJson(mesh.material) } : {}),
        })
    }

    const modelAsset = bindings.modelAssetOf(gameObject.id)
    if (modelAsset !== undefined) {
        const materials: Record<string, IMaterialOverrideJson> = {}
        const root = bindings.modelRootOf(gameObject.id)
        if (root) {
            walkModelMeshes(scene, root, (material) => {
                const key = materialKey(material)
                if (key) {
                    materials[key] = materialToJson(material)
                }
            })
        }
        out.push({
            type: 'model',
            asset: modelAsset,
            ...(Object.keys(materials).length > 0 ? { materials } : {}),
        } satisfies IModelComponentJson)
    }

    if (gameObject instanceof PerspectiveCamera) {
        out.push({
            type: 'camera',
            active: bindings.isActiveCamera(gameObject),
            fov: gameObject.fov,
            zNear: gameObject.zNear,
            zFar: gameObject.zFar,
        } satisfies ICameraComponentJson)
    }

    const listener = gameObject.getComponent(EntityTypes.audioListener)
    if (listener) {
        out.push({
            type: 'audioListener',
            enabled: listener.enabled,
        } satisfies IAudioListenerComponentJson)
    }

    const body = gameObject.getComponent(EntityTypes.rigidBody)
    if (body) {
        out.push({
            type: 'rigidBody',
            bodyType: body.bodyType,
        } satisfies IRigidBodyComponentJson)
    }

    for (const collider of gameObject.getComponents(EntityTypes.collider)) {
        out.push({
            type: 'collider',
            shape: shapeToJson(collider.shape),
            offset: vec3ToTuple(collider.offset),
            layers: {
                membership: collider.layers.membership,
                filter: collider.layers.filter,
            },
            ...(collider.density !== undefined
                ? { density: collider.density }
                : {}),
        } satisfies IColliderComponentJson)
    }

    for (const decal of gameObject.getComponents(EntityTypes.decal)) {
        out.push({
            type: 'decal',
            material: decalMaterialToJson(
                decal.material,
                bindings.decalAssetsOf(decal.id) ?? {}
            ),
            position: vec3ToTuple(decal.position),
            normal: vec3ToTuple(decal.normal),
            roll: decal.roll * RAD_TO_DEG,
            size: vec3ToTuple(decal.size),
            opacity: decal.opacity,
            ...(decal.lifetime !== undefined
                ? { lifetime: decal.lifetime }
                : {}),
            fadeTime: decal.fadeTime,
            priority: decal.priority,
            angleFade: decal.angleFade,
        } satisfies IDecalComponentJson)
    }

    for (const light of gameObject.getComponents(EntityTypes.light)) {
        if (light instanceof DirectionalLightV2) {
            out.push({
                type: 'directionalLight',
                color: vec3ToTuple(light.color),
                intensity: light.intensity,
                direction: vec3ToTuple(light.direction),
            } satisfies IDirectionalLightComponentJson)
        } else if (light instanceof SpotLight) {
            out.push({
                type: 'spotLight',
                color: vec3ToTuple(light.color),
                intensity: light.intensity,
                position: vec3ToTuple(light.position),
                direction: vec3ToTuple(light.direction),
                // the live property stores cos(half-angle) — the document
                // authors degrees
                cutoff:
                    (Math.acos(Math.min(1, Math.max(-1, light.cutoff))) * 180) /
                    Math.PI,
                attenuationConstant: light.attenuationConstant,
                attenuationLinear: light.attenuationLinear,
                attenuationExponential: light.attenuationExponential,
            } satisfies ISpotLightComponentJson)
        } else if (light instanceof PointLight) {
            out.push({
                type: 'pointLight',
                color: vec3ToTuple(light.color),
                intensity: light.intensity,
                position: vec3ToTuple(light.position),
                attenuationConstant: light.attenuationConstant,
                attenuationLinear: light.attenuationLinear,
                attenuationExponential: light.attenuationExponential,
            } satisfies IPointLightComponentJson)
        }
    }

    const animator = bindings.settingOf(gameObject.id, 'animator')
    if (animator) {
        out.push(animator as IAnimatorComponentJson)
    }
    const controller = bindings.settingOf(gameObject.id, 'characterController')
    if (controller) {
        out.push(controller as ICharacterControllerComponentJson)
    }
    for (const source of gameObject.getComponents(EntityTypes.audioSource)) {
        const asset = bindings.audioAssetOf(source.id)
        out.push({
            type: 'audioSource',
            ...(asset ? { asset } : {}),
            enabled: source.enabled,
            playOnAwake: source.playOnAwake,
            spatial: source.spatial,
            loop: source.loop,
            volume: source.volume,
            muted: source.muted,
            playbackRate: source.playbackRate,
            panningModel: source.panningModel,
            distanceModel: source.distanceModel,
            refDistance: source.refDistance,
            maxDistance: source.maxDistance,
            rolloffFactor: source.rolloffFactor,
            coneInnerAngle: source.coneInnerAngle,
            coneOuterAngle: source.coneOuterAngle,
            coneOuterGain: source.coneOuterGain,
        } satisfies IAudioSourceComponentJson)
    }

    for (const script of gameObject.getComponents(EntityTypes.script)) {
        out.push({
            type: 'script',
            cid: script.persistenceId,
            asset: script.asset ?? '',
            enabled: script.enabled,
            properties: structuredClone(script.properties),
        } satisfies IScriptComponentJson)
    }

    return out
}
