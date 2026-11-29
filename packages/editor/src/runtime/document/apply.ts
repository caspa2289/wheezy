import {
    createGradientSkybox,
    createSolidSkybox,
    GameObject,
    type IGameObject,
    type IScene,
    PerspectiveCamera,
    renderer,
    Transform,
    type TSkyboxBitmaps,
} from '@wheezy/engine'
import { mat4, vec3 } from 'wgpu-matrix'
import { type DocumentBindings } from './bindings'
import { applyComponent } from './components'
import {
    type ICameraComponentJson,
    type IDocumentNode,
    type IEnvironmentJson,
    type ISceneDocument,
    type TSkyboxJson,
    normalizeSceneDocument,
} from './types'

export interface IApplyOptions {
    /** prefix for relative asset paths; default '/project/' (editor dev server) */
    assetBase?: string
}

/** TSkyboxBitmaps face order */
const CUBEMAP_FACES = ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const

/**
 * Instantiates a normalized scene document into a live scene: fills the
 * bindings' asset registry, records the environment on the scene for activation,
 * then creates the nodes IN DOCUMENT ORDER (parents before children — the
 * loader throws on a forward parent reference).
 *
 * Shared by the editor (loading a document into the EditorScene), play mode
 * and exported apps (via `loadScene`).
 */
export async function applyDocument(
    scene: IScene,
    document: ISceneDocument,
    bindings: DocumentBindings,
    options?: IApplyOptions
): Promise<void> {
    document = normalizeSceneDocument(document)
    const assetBase = options?.assetBase ?? '/project/'

    for (const [assetId, asset] of Object.entries(document.assets ?? {})) {
        bindings.assets.set(assetId, asset)
    }
    if (document.meta?.name) {
        bindings.documentName = document.meta.name
    }

    await applyEnvironment(scene, document.environment, bindings, assetBase)

    for (const nodeJson of document.nodes ?? []) {
        if (bindings.gameObjectByNodeId(nodeJson.id)) {
            throw new Error(
                `wheezy editor: duplicate document node id '${nodeJson.id}'`
            )
        }
        let parent: IGameObject = scene.root
        if (nodeJson.parent !== null) {
            const parentGameObject = bindings.gameObjectByNodeId(
                nodeJson.parent
            )
            if (!parentGameObject) {
                throw new Error(
                    `wheezy editor: node '${nodeJson.id}' references unknown parent '${nodeJson.parent}' — nodes must be ordered parents-first`
                )
            }
            parent = parentGameObject
        }
        await instantiateNode(scene, nodeJson, parent, bindings, assetBase)
    }
}

/**
 * Creates ONE document node (GameObject + transform + every component in
 * array order) under `parent` and binds it to its document id. Component
 * order matters: `model` before `animator`, `rigidBody` before
 * `collider`/`characterController`. Used by `applyDocument` and by the
 * editor's create/undo operations (which re-instantiate serialized node
 * fragments under their ORIGINAL document ids).
 */
export async function instantiateNode(
    scene: IScene,
    nodeJson: IDocumentNode,
    parent: IGameObject,
    bindings: DocumentBindings,
    assetBase = '/project/'
): Promise<IGameObject> {
    // camera nodes ARE PerspectiveCamera GameObjects (the camera is not a
    // component) — zNear/zFar are construction-only, so the node object
    // must be built from the camera component's JSON
    const cameraJson = nodeJson.components.find(
        (component): component is ICameraComponentJson =>
            component.type === 'camera'
    )
    let gameObject: IGameObject
    if (cameraJson) {
        const camera = new PerspectiveCamera({
            canvasWidth: renderer.context.canvas.width,
            canvasHeight: renderer.context.canvas.height,
            zNear: cameraJson.zNear,
            zFar: cameraJson.zFar,
        })
        mat4.copy(new Float32Array(nodeJson.transform.matrix), camera.matrix)
        gameObject = camera
    } else {
        const node = new GameObject()
        new Transform(node, new Float32Array(nodeJson.transform.matrix))
        gameObject = node
    }
    gameObject.name = nodeJson.name
    scene.objectManager.addObject(gameObject, parent)
    bindings.bindNode(gameObject, nodeJson.id)

    for (const componentJson of nodeJson.components) {
        await applyComponent(componentJson, {
            scene,
            node: gameObject,
            bindings,
            assetBase,
        })
    }
    return gameObject
}

async function applyEnvironment(
    scene: IScene,
    environment: IEnvironmentJson | undefined,
    bindings: DocumentBindings,
    assetBase: string
): Promise<void> {
    if (!environment) {
        return
    }
    if (environment.ambient) {
        scene.environment ??= {}
        scene.environment.ambientColor = vec3.create(
            environment.ambient.color[0],
            environment.ambient.color[1],
            environment.ambient.color[2]
        )
        scene.environment.ambientIntensity = environment.ambient.intensity
    }
    if (environment.exposure !== undefined) {
        scene.environment ??= {}
        scene.environment.exposure = environment.exposure
    }
    if (environment.antiAliasing) {
        scene.environment ??= {}
        scene.environment.antiAliasing = environment.antiAliasing
    }
    if (environment.skybox !== undefined) {
        await applySkybox(environment.skybox, bindings, assetBase, scene, false)
    }
}

export async function applySkybox(
    skybox: TSkyboxJson | null,
    bindings: DocumentBindings,
    assetBase: string,
    scene?: IScene,
    applyRenderer = true
) {
    if (!skybox) {
        bindings.skybox = null
        if (scene) {
            scene.environment ??= {}
            scene.environment.skyboxBitmaps = null
        }
        if (applyRenderer) {
            await renderer.setDefaultSkyBoxTexture()
        }
        return
    }
    if (skybox.mode === 'color') {
        const bitmaps = await createSolidSkybox(vec3.create(...skybox.color))
        if (scene) {
            scene.environment ??= {}
            scene.environment.skyboxBitmaps = bitmaps
        }
        if (applyRenderer) {
            renderer.setSkyBoxTexture(bitmaps)
        }
        bindings.skybox = structuredClone(skybox)
        return
    }
    if (skybox.mode === 'gradient') {
        const bitmaps = await createGradientSkybox(
            vec3.create(...skybox.topColor),
            vec3.create(...skybox.bottomColor)
        )
        if (scene) {
            scene.environment ??= {}
            scene.environment.skyboxBitmaps = bitmaps
        }
        if (applyRenderer) {
            renderer.setSkyBoxTexture(bitmaps)
        }
        bindings.skybox = structuredClone(skybox)
        return
    }
    if (!skybox.asset) {
        bindings.skybox = { mode: 'cubemap' }
        return
    }
    const asset = bindings.assets.get(skybox.asset)
    if (!asset || asset.kind !== 'cubemap') {
        throw new Error(
            `wheezy editor: environment.skybox references unknown cubemap asset '${skybox.asset}'`
        )
    }
    const bitmaps = await Promise.all(
        CUBEMAP_FACES.map(async (face) => {
            const url = `${assetBase}${asset.basePath}_${face}.${asset.format}`
            const response = await fetch(url)
            if (!response.ok) {
                throw new Error(
                    `wheezy editor: cubemap face load failed (${response.status}): ${url}`
                )
            }
            return createImageBitmap(await response.blob())
        })
    )
    if (scene) {
        scene.environment ??= {}
        scene.environment.skyboxBitmaps = bitmaps as TSkyboxBitmaps
    }
    if (applyRenderer) {
        renderer.setSkyBoxTexture(bitmaps as TSkyboxBitmaps)
    }
    bindings.skybox = { mode: 'cubemap', asset: skybox.asset }
}
