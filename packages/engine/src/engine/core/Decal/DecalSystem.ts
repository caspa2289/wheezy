import { mat4, vec3, vec4, type Mat4, type Vec3 } from 'wgpu-matrix'
import {
    DECAL_CHANNELS,
    EntityTypes,
    type IDecal,
    type IDecalMaterial,
    type IDecalMaterialInit,
    type IDecalProps,
    type IDecalSpawnOptions,
    type IDecalSystem,
    type IGameObject,
    type IMaterialTexture,
    type IScene,
    type TDecalChannelMask,
    type TDecalImageSource,
} from '../../types'
import { renderer } from '../globals'
import { Decal } from './Decal'
import { MAX_DECALS } from '../Renderer/constants'

const scratchWorld = mat4.identity() as Mat4
const scratchInverse = mat4.identity() as Mat4
const scratchPosition = vec3.create()
const scratchNormal = vec3.create()
const scratchUpLocal = vec3.create()
const scratchProjected = vec3.create()
const scratchAxisX = vec3.create()
const scratchAxisY = vec3.create()
/** the engine's forward — the fallback roll reference on horizontal surfaces */
const WORLD_UP = vec3.create(0, 1, 0)
const WORLD_FORWARD = vec3.create(0, 0, -1)

/**
 * World→local for a DIRECTION (a surface normal or the roll reference):
 * `transpose(upper3×3(worldMatrix))`, which is the correct world→local normal
 * transform — the inverse-transpose would be the local→world one. For an
 * unscaled node this equals the plain inverse. Reads the `scratchWorld` the
 * caller resolved immediately before.
 */
function worldDirectionToLocal(direction: Vec3, dst: Vec3): Vec3 {
    const x = direction[0]!
    const y = direction[1]!
    const z = direction[2]!
    dst[0] = scratchWorld[0]! * x + scratchWorld[1]! * y + scratchWorld[2]! * z
    dst[1] = scratchWorld[4]! * x + scratchWorld[5]! * y + scratchWorld[6]! * z
    dst[2] = scratchWorld[8]! * x + scratchWorld[9]! * y + scratchWorld[10]! * z
    return dst
}

/**
 * Scene-owned decal director (peer of `physics`/`audio`). Holds the live decal
 * list, converts world-space placements into receiver-local ones, owns the GPU
 * textures of the materials it created, and advances lifetimes once per frame
 * (`Engine.step`, after physics).
 *
 * The GPU side lives in the renderer's `DecalUploader`, which reads this list
 * every frame — registering a decal allocates nothing, so components can be
 * created before the first render.
 */
export class DecalSystem implements IDecalSystem {
    /**
     * gates lifetime ticking only — registration and rendering are unaffected.
     * The editor sets this false so authored decals never expire while being
     * edited (same convention as physics/animations/scripts/audio).
     */
    enabled = true
    maxDecals = MAX_DECALS
    /**
     * true by default: gameplay decals (bullet holes, impacts) accumulate
     * without bound, so the oldest makes room for the newest. Set false to
     * keep a hard cap instead — registration then destroys the incoming decal
     * and warns once.
     */
    evictOldest = true

    #scene: IScene
    #decals: IDecal[] = []
    /** materials whose textures this system uploaded (and therefore destroys) */
    #ownedMaterials = new Set<IDecalMaterial>()
    #ownedTextures = new Set<GPUTexture>()
    #sampler?: GPUSampler
    #defaults = new Map<string, IMaterialTexture>()
    #capacityWarned = false

    constructor(scene: IScene) {
        this.#scene = scene
    }

    get decals(): readonly IDecal[] {
        return this.#decals
    }

    registerDecal(decal: IDecal) {
        if (this.#decals.length >= this.maxDecals) {
            if (this.evictOldest) {
                this.#decals[0]!.destroy()
            } else {
                if (!this.#capacityWarned) {
                    this.#capacityWarned = true
                    console.warn(
                        `wheezy: decal count exceeds maxDecals (${this.maxDecals}) — new decals are discarded unless evictOldest is enabled`
                    )
                }
                decal.destroy()
                return
            }
        }
        this.#decals.push(decal)
    }

    unregisterDecal(decal: IDecal) {
        const index = this.#decals.indexOf(decal)
        if (index !== -1) {
            this.#decals.splice(index, 1)
        }
    }

    forGameObject(gameObject: IGameObject): IDecal[] {
        return gameObject.getComponents(EntityTypes.decal)
    }

    /**
     * World placement → receiver-local placement. The decal's local frame is
     * its parent node's frame (the Collider.offset convention): the point goes
     * through the inverse of the node's WORLD matrix, while directions (the
     * surface normal and the roll reference) go through that matrix's
     * TRANSPOSE — the world→local normal transform, which keeps non-uniformly
     * scaled receivers pointing the right way.
     */
    toLocalPlacement(
        gameObject: IGameObject,
        worldPosition: Vec3,
        worldNormal: Vec3,
        up?: Vec3
    ): { position: Vec3; normal: Vec3; roll: number } {
        this.#scene.objectManager.resolveWorldMatrix(gameObject, scratchWorld)
        mat4.inverse(scratchWorld, scratchInverse)

        const position = vec3.transformMat4(
            worldPosition,
            scratchInverse,
            scratchPosition
        )
        const normal = worldDirectionToLocal(worldNormal, scratchNormal)
        if (vec3.len(normal) > 1e-6) {
            vec3.normalize(normal, normal)
        } else {
            vec3.copy(vec3.create(0, 0, 1), normal)
        }

        // roll: align the decal's in-plane up with `up` projected onto the
        // plane. The uploader builds its zero-roll basis as
        // x0 = normalize(cross(ref, z)), y0 = cross(z, x0) with ref = +Y
        // (or +X when z is near ±Y) — mirrored here so the two agree.
        const reference = up ?? WORLD_UP
        const upLocal = worldDirectionToLocal(reference, scratchUpLocal)
        const z = normal
        const refAxis = Math.abs(z[1]!) > 0.99 ? vec3.create(1, 0, 0) : WORLD_UP
        const x0 = vec3.normalize(
            vec3.cross(refAxis, z, scratchAxisX),
            scratchAxisX
        )
        const y0 = vec3.cross(z, x0, scratchAxisY)

        // upLocal projected into the decal plane
        const projected = vec3.sub(
            upLocal,
            vec3.scale(z, vec3.dot(upLocal, z), vec3.create()),
            scratchProjected
        )
        let roll = 0
        if (vec3.len(projected) > 1e-5) {
            vec3.normalize(projected, projected)
            roll = Math.atan2(-vec3.dot(projected, x0), vec3.dot(projected, y0))
        } else if (up === undefined) {
            // a horizontal surface with the default world up: fall back to the
            // engine's forward so floor decals read as upright from above
            return this.toLocalPlacement(
                gameObject,
                worldPosition,
                worldNormal,
                WORLD_FORWARD
            )
        }
        return {
            position: vec3.clone(position),
            normal: vec3.clone(normal),
            roll,
        }
    }

    /**
     * Raycasts the scene's physics world and attaches a decal to whatever was
     * hit, in the hit object's node frame — so it follows the object afterwards.
     * Placement precision equals collider precision: a trimesh/box collider
     * gives the true surface, an object with no collider is not hittable at all.
     */
    spawnAt(
        origin: Vec3,
        direction: Vec3,
        options: IDecalSpawnOptions
    ): IDecal | undefined {
        const hit = this.#scene.physics.raycast(
            origin,
            direction,
            options.maxDistance ?? 100,
            {
                layers: options.layers,
                solid: options.solid,
            }
        )
        if (!hit) {
            return undefined
        }
        const local = this.toLocalPlacement(
            hit.gameObject,
            hit.point,
            hit.normal,
            options.up
        )
        const props: IDecalProps = {
            material: options.material,
            position: local.position,
            normal: local.normal,
            roll: local.roll,
            size: options.size,
            opacity: options.opacity,
            lifetime: options.lifetime,
            fadeTime: options.fadeTime,
            priority: options.priority,
            angleFade: options.angleFade,
        }
        return new Decal(hit.gameObject, this, props)
    }

    update(dtSeconds: number) {
        if (!this.enabled || dtSeconds <= 0) {
            return
        }
        // backwards: destroy() unregisters, which splices this very index
        for (let i = this.#decals.length - 1; i >= 0; i--) {
            const decal = this.#decals[i]!
            if (decal.remaining === Infinity) {
                continue
            }
            decal.remaining -= dtSeconds
            if (decal.remaining <= 0) {
                decal.destroy()
            }
        }
    }

    /**
     * Uploads decal textures and derives the channel mask: base color is
     * always written, the other channels only when they have something to
     * contribute — a plain color decal must not flatten the receiver's
     * roughness/metallic to the material defaults.
     */
    async createMaterial(init: IDecalMaterialInit): Promise<IDecalMaterial> {
        const baseColor = await this.#upload(init.baseColor)
        const normal = await this.#upload(init.normal)
        const metallicRoughness = await this.#upload(init.metallicRoughness)
        const emission = await this.#upload(init.emission)

        let channels: TDecalChannelMask = DECAL_CHANNELS.baseColor
        if (normal) {
            channels |= DECAL_CHANNELS.normal
        }
        const metallic = init.metallic ?? 0
        const roughness = init.roughness ?? 1
        const occlusion = init.occlusion ?? 1
        if (metallicRoughness || init.affectsOrm) {
            channels |= DECAL_CHANNELS.orm
        }
        const emissiveFactor = init.emissiveFactor ?? vec3.create()
        if (emission || vec3.len(emissiveFactor) > 0) {
            channels |= DECAL_CHANNELS.emission
        }

        const material: IDecalMaterial = {
            baseColorTexture: baseColor ?? this.#defaultTexture('white'),
            normalTexture: normal ?? this.#defaultTexture('normal'),
            metallicRoughnessTexture:
                metallicRoughness ?? this.#defaultTexture('white'),
            emissionTexture: emission ?? this.#defaultTexture('black'),
            baseColorFactor: init.baseColorFactor
                ? vec4.clone(init.baseColorFactor)
                : vec4.create(1, 1, 1, 1),
            emissiveFactor: vec3.clone(emissiveFactor),
            metallic,
            roughness,
            occlusion,
            normalScale: init.normalScale ?? 1,
            channels: init.channels ?? channels,
        }
        this.#ownedMaterials.add(material)
        return material
    }

    destroyMaterial(material: IDecalMaterial) {
        if (!this.#ownedMaterials.delete(material)) {
            return
        }
        for (const entry of [
            material.baseColorTexture,
            material.normalTexture,
            material.metallicRoughnessTexture,
            material.emissionTexture,
        ]) {
            const texture = entry?.texture
            if (texture && this.#ownedTextures.has(texture)) {
                this.#ownedTextures.delete(texture)
                texture.destroy()
            }
        }
    }

    dispose() {
        for (let i = this.#decals.length - 1; i >= 0; i--) {
            this.#decals[i]!.destroy()
        }
        this.#decals.length = 0
        for (const material of [...this.#ownedMaterials]) {
            this.destroyMaterial(material)
        }
        this.#ownedMaterials.clear()
        for (const texture of this.#ownedTextures) {
            texture.destroy()
        }
        this.#ownedTextures.clear()
        for (const entry of this.#defaults.values()) {
            entry.texture?.destroy()
        }
        this.#defaults.clear()
        this.#sampler = undefined
    }

    /** the shared clamp-to-edge sampler every decal texture uses */
    #getSampler(): GPUSampler {
        return (this.#sampler ??= renderer.device.createSampler({
            label: 'decal sampler',
            magFilter: 'linear',
            minFilter: 'linear',
            mipmapFilter: 'nearest',
            // a decal must not tile out of its box
            addressModeU: 'clamp-to-edge',
            addressModeV: 'clamp-to-edge',
        }))
    }

    /** 1×1 stand-ins bound when a channel has no texture of its own */
    #defaultTexture(kind: 'white' | 'black' | 'normal'): IMaterialTexture {
        const cached = this.#defaults.get(kind)
        if (cached) {
            return cached
        }
        const pixel =
            kind === 'white'
                ? [255, 255, 255, 255]
                : kind === 'black'
                  ? [0, 0, 0, 0]
                  : [128, 128, 255, 255]
        const bitmap = new ImageData(new Uint8ClampedArray(pixel), 1, 1)
        // NOT registered as owned: the defaults are shared by every material
        // that omits the channel, so destroying one material must not destroy
        // them — dispose() tears them down instead
        const entry = this.#createTexture(bitmap, false)
        this.#defaults.set(kind, entry)
        return entry
    }

    async #upload(
        source: TDecalImageSource | undefined
    ): Promise<IMaterialTexture | undefined> {
        if (!source) {
            return undefined
        }
        const bitmap = await toImageBitmap(source)
        return this.#createTexture(bitmap, true)
    }

    #createTexture(
        source: ImageBitmap | ImageData,
        owned: boolean
    ): IMaterialTexture {
        const width = source.width
        const height = source.height
        const texture = renderer.device.createTexture({
            label: 'decal texture',
            size: [width, height, 1],
            format: 'rgba8unorm',
            // RENDER_ATTACHMENT is required on the destination of
            // copyExternalImageToTexture (dawn rejects it otherwise), even
            // though decals only ever sample the result
            usage:
                GPUTextureUsage.TEXTURE_BINDING |
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.RENDER_ATTACHMENT,
        })
        renderer.device.queue.copyExternalImageToTexture(
            { source },
            { texture },
            [width, height, 1]
        )
        if (owned) {
            this.#ownedTextures.add(texture)
        }
        return {
            view: texture.createView(),
            sampler: this.#getSampler(),
            texture,
        }
    }
}

/** normalizes every accepted image source into an ImageBitmap */
async function toImageBitmap(
    source: TDecalImageSource
): Promise<ImageBitmap | ImageData> {
    if (typeof source === 'string') {
        const response = await fetch(source)
        if (!response.ok) {
            throw new Error(
                `wheezy decals: failed to load '${source}' (HTTP ${response.status})`
            )
        }
        return createImageBitmap(await response.blob())
    }
    if (source instanceof Blob) {
        return createImageBitmap(source)
    }
    return source
}
