import {
    EntityTypes,
    type IDecalMaterial,
    type IGameObject,
    type IPropertySchema,
    type IScene,
    renderer,
} from '@wheezy/engine'
import { mat4 } from 'wgpu-matrix'
import {
    applyComponent,
    decalMaterialToJson,
    resolveDecalMaterial,
    type DocumentBindings,
    type IDecalAssetRefs,
    type IDocumentNode,
    type IPrefabDocument,
    instantiateNode,
    preparePrefabInstance,
    LightGizmo,
    serializeComponents,
    serializeNodeTree,
    type TComponentJson,
    type TDecalTextureChannel,
    type TMatrixJson,
} from '../../runtime'
import { type IEditorCommand } from './CommandStack'
import { AudioSourceGizmo } from '../gizmos/AudioSourceGizmo'

/**
 * Undoable editor operations. Every document mutation goes through one of
 * these command factories + the CommandStack, so the live scene and the
 * serialized document can never drift apart and every edit is reversible.
 * Delete captures the subtree as a document FRAGMENT (original node ids
 * kept), so undo re-instantiates it identically — model GLBs come from the
 * bindings' shared cache, no refetch.
 */

export interface IEditorContext {
    scene: IScene
    bindings: DocumentBindings
    assetBase: string
    /** refresh hook: pick proxies, hierarchy, inspector, selection box */
    onNodesChanged: (nodeIds?: string[]) => void
    /** the selection was (possibly) destroyed — clear/redirect it */
    onNodeRemoved: (nodeId: string) => void
}

export interface ICreateNodeSpec {
    name: string
    parentNodeId?: string | null
    /** column-major 16 numbers; default identity */
    matrix?: TMatrixJson
    components?: TComponentJson[]
    /** pre-assigned document id (the create menu assigns one so it can
     * select the node right after the command runs); minted when omitted */
    nodeId?: string
}

const IDENTITY_MATRIX: TMatrixJson = [
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]

/** every GameObject of the subtree, INCLUDING asset-owned descendants */
function collectFullSubtree(scene: IScene, root: IGameObject): IGameObject[] {
    const out: IGameObject[] = []
    const walk = (gameObject: IGameObject) => {
        out.push(gameObject)
        const path = scene.objectManager.getObjectPath(gameObject)
        const content = path
            ? scene.objectManager.sceneTree.getNodeContentAt(path)
            : null
        content?.children?.forEach((child) => walk(child.gameObject))
    }
    walk(root)
    return out
}

function deepUnbind(
    scene: IScene,
    bindings: DocumentBindings,
    root: IGameObject
) {
    for (const gameObject of collectFullSubtree(scene, root)) {
        bindings.unbindNode(gameObject)
        bindings.unmarkAssetOwned(gameObject.id)
    }
}

/** doc id of the node's current tree parent (null when directly under root) */
function currentParentDocId(
    scene: IScene,
    bindings: DocumentBindings,
    gameObject: IGameObject
): { docId: string | null; gameObject: IGameObject | null } {
    const path = scene.objectManager.getObjectPath(gameObject)
    if (!path || path.length < 2) {
        return { docId: null, gameObject: null }
    }
    const parentContent = scene.objectManager.sceneTree.getNodeContentAt(
        path.slice(0, -1)
    )
    const parent = parentContent?.gameObject
    if (!parent || parent === scene.root) {
        return { docId: null, gameObject: null }
    }
    return {
        docId: bindings.isTracked(parent.id) ? bindings.nodeId(parent) : null,
        gameObject: parent,
    }
}

export function createNodeCommand(
    ctx: IEditorContext,
    spec: ICreateNodeSpec
): IEditorCommand {
    // the id is minted ONCE so undo/redo cycles keep a stable document node
    const nodeId = spec.nodeId ?? crypto.randomUUID()
    const nodeJson: IDocumentNode = {
        id: nodeId,
        name: spec.name,
        parent: spec.parentNodeId ?? null,
        transform: { matrix: [...(spec.matrix ?? IDENTITY_MATRIX)] },
        components: spec.components ?? [],
    }
    return {
        label: `create ${spec.name}`,
        async do() {
            const parent =
                (nodeJson.parent !== null
                    ? ctx.bindings.gameObjectByNodeId(nodeJson.parent)
                    : undefined) ?? ctx.scene.root
            await instantiateNode(
                ctx.scene,
                nodeJson,
                parent,
                ctx.bindings,
                ctx.assetBase
            )
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            deepUnbind(ctx.scene, ctx.bindings, gameObject)
            ctx.scene.destroyGameObject(gameObject)
            ctx.onNodeRemoved(nodeId)
            ctx.onNodesChanged()
        },
    }
}

export function deleteNodeCommand(
    ctx: IEditorContext,
    nodeId: string
): IEditorCommand {
    let fragment: IDocumentNode[] = []
    let parentNodeId: string | null = null
    let captured = false
    return {
        label: 'delete node',
        do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            if (!captured) {
                const parent = currentParentDocId(
                    ctx.scene,
                    ctx.bindings,
                    gameObject
                )
                parentNodeId = parent.docId
                fragment = serializeNodeTree(
                    ctx.scene,
                    ctx.bindings,
                    gameObject,
                    parentNodeId
                )
                captured = true
            }
            deepUnbind(ctx.scene, ctx.bindings, gameObject)
            ctx.scene.destroyGameObject(gameObject)
            ctx.onNodeRemoved(nodeId)
            ctx.onNodesChanged()
        },
        async undo() {
            for (const nodeJson of fragment) {
                const parent =
                    (nodeJson.parent !== null
                        ? ctx.bindings.gameObjectByNodeId(nodeJson.parent)
                        : undefined) ?? ctx.scene.root
                await instantiateNode(
                    ctx.scene,
                    nodeJson,
                    parent,
                    ctx.bindings,
                    ctx.assetBase
                )
            }
            ctx.onNodesChanged(fragment.map((node) => node.id))
        },
    }
}

export function renameNodeCommand(
    ctx: IEditorContext,
    nodeId: string,
    newName: string
): IEditorCommand {
    let oldName = ''
    let captured = false
    return {
        label: `rename ${newName}`,
        do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            if (!captured) {
                oldName = gameObject.name
                captured = true
            }
            gameObject.name = newName
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (gameObject) {
                gameObject.name = oldName
            }
            ctx.onNodesChanged([nodeId])
        },
    }
}

export function reparentNodeCommand(
    ctx: IEditorContext,
    nodeId: string,
    newParentId: string | null
): IEditorCommand {
    let oldParentId: string | null = null
    let captured = false
    const reparent = (parentId: string | null) => {
        const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
        if (!gameObject) {
            return
        }
        const parent =
            (parentId !== null
                ? ctx.bindings.gameObjectByNodeId(parentId)
                : undefined) ?? ctx.scene.root
        ctx.scene.objectManager.reparentObject(gameObject, parent)
    }
    return {
        label: 'reparent node',
        do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            if (!captured) {
                oldParentId = currentParentDocId(
                    ctx.scene,
                    ctx.bindings,
                    gameObject
                ).docId
                captured = true
            }
            // cycle guard: refuse to parent a node into its own subtree
            if (newParentId !== null) {
                const target = ctx.bindings.gameObjectByNodeId(newParentId)
                if (
                    target &&
                    collectFullSubtree(ctx.scene, gameObject).includes(target)
                ) {
                    return
                }
            }
            reparent(newParentId)
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            reparent(oldParentId)
            ctx.onNodesChanged([nodeId])
        },
    }
}

/**
 * Transform edit. `fromMatrix` supports coalesced gizmo drags: the drag
 * writes the live matrix directly for preview, then ONE command is executed
 * on pointer-up with the explicit original matrix (lazy capture would see
 * the already-dragged value).
 */
export function setTransformCommand(
    ctx: IEditorContext,
    nodeId: string,
    newMatrix: TMatrixJson,
    fromMatrix?: TMatrixJson
): IEditorCommand {
    let oldMatrix: TMatrixJson = [...IDENTITY_MATRIX]
    let captured = false
    if (fromMatrix !== undefined) {
        oldMatrix = [...fromMatrix]
        captured = true
    }
    const write = (values: TMatrixJson) => {
        const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
        if (!gameObject) {
            return
        }
        mat4.copy(new Float32Array(values), gameObject.transform.matrix)
    }
    return {
        label: 'transform',
        do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            if (!captured) {
                oldMatrix = Array.from(gameObject.transform.matrix)
                captured = true
            }
            write(newMatrix)
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            write(oldMatrix)
            ctx.onNodesChanged([nodeId])
        },
    }
}

const cloneValue = (value: unknown): unknown =>
    Array.isArray(value)
        ? [...(value as number[])]
        : value instanceof Float32Array
          ? Array.from(value)
          : value

/**
 * Generic property edit driven by an `IPropertySchema` (from the engine's
 * `describe()` — the inspector never touches component fields directly).
 */
export function setPropertyCommand(
    ctx: IEditorContext,
    nodeId: string,
    componentLabel: string,
    schema: IPropertySchema,
    newValue: number | boolean | string | Float32Array | number[] | null
): IEditorCommand {
    let oldValue: unknown
    let captured = false
    return {
        label: `${componentLabel}.${schema.key}`,
        do() {
            if (!captured) {
                oldValue = cloneValue(schema.get())
                captured = true
            }
            schema.set?.(newValue as never)
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            schema.set?.(oldValue as never)
            ctx.onNodesChanged([nodeId])
        },
    }
}

export function setAudioSourceAssetCommand(
    ctx: IEditorContext,
    nodeId: string,
    sourceIndex: number,
    assetId: string | null
): IEditorCommand {
    let previousAsset: string | undefined
    let previousClip: AudioBuffer | null = null
    let captured = false

    const apply = async (nextAsset: string | null) => {
        const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
        const source = gameObject?.getComponents(EntityTypes.audioSource)[
            sourceIndex
        ]
        if (!gameObject || !source) {
            return
        }
        if (!captured) {
            previousAsset = ctx.bindings.audioAssetOf(source.id)
            previousClip = source.clip
            captured = true
        }

        let clip: AudioBuffer | null = null
        if (nextAsset) {
            const asset = ctx.bindings.assets.get(nextAsset)
            if (!asset || asset.kind !== 'audio') {
                throw new Error(
                    `wheezy editor: unknown audio asset '${nextAsset}'`
                )
            }
            clip = await ctx.scene.audio.loadClip(ctx.assetBase + asset.path)
        }
        source.clip = clip
        if (nextAsset) {
            ctx.bindings.setAudioAsset(source.id, nextAsset)
        } else {
            ctx.bindings.clearAudioAsset(source.id)
        }
        ctx.onNodesChanged([nodeId])
    }

    return {
        label: 'audioSource.asset',
        do: () => apply(assetId),
        undo: () => {
            if (previousAsset) {
                return apply(previousAsset)
            }
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            const source = gameObject?.getComponents(EntityTypes.audioSource)[
                sourceIndex
            ]
            if (source) {
                source.clip = previousClip
                ctx.bindings.clearAudioAsset(source.id)
                ctx.onNodesChanged([nodeId])
            }
        },
    }
}

/**
 * Swaps one image asset on a decal material channel. A live material is a set
 * of GPU textures, so the whole material is rebuilt through the same cached
 * resolver the document apply uses (identical refs + factors reuse one
 * upload). Undo restores the previous material object and its asset refs.
 */
export function setDecalAssetCommand(
    ctx: IEditorContext,
    nodeId: string,
    decalIndex: number,
    channel: TDecalTextureChannel,
    assetId: string | null
): IEditorCommand {
    let previousRefs: IDecalAssetRefs | undefined
    let previousMaterial: IDecalMaterial | undefined
    let captured = false

    const decalOf = () =>
        ctx.bindings
            .gameObjectByNodeId(nodeId)
            ?.getComponents(EntityTypes.decal)[decalIndex]

    return {
        label: `decal.${channel}`,
        async do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            const decal = decalOf()
            if (!gameObject || !decal) {
                return
            }
            if (!captured) {
                previousRefs = ctx.bindings.decalAssetsOf(decal.id)
                previousMaterial = decal.material
                captured = true
            }
            const refs: IDecalAssetRefs = {
                ...(ctx.bindings.decalAssetsOf(decal.id) ?? {}),
            }
            if (assetId) {
                refs[channel] = assetId
            } else {
                delete refs[channel]
            }
            decal.material = await resolveDecalMaterial(
                decalMaterialToJson(decal.material, refs),
                {
                    scene: ctx.scene,
                    node: gameObject,
                    bindings: ctx.bindings,
                    assetBase: ctx.assetBase,
                }
            )
            ctx.bindings.setDecalAssets(decal.id, refs)
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            const decal = decalOf()
            if (!decal || !previousMaterial) {
                return
            }
            decal.material = previousMaterial
            if (previousRefs) {
                ctx.bindings.setDecalAssets(decal.id, previousRefs)
            } else {
                ctx.bindings.clearDecalAssets(decal.id)
            }
            ctx.onNodesChanged([nodeId])
        },
    }
}

/** which component of a node a removal targets */
export type TComponentTarget =
    | { kind: 'rigidBody' }
    | { kind: 'collider'; index: number }
    | { kind: 'decal'; index: number }
    | { kind: 'light'; index: number }
    | { kind: 'primitive' }
    | { kind: 'script'; index: number }
    | { kind: 'audioListener' }
    | { kind: 'audioSource'; index: number }

/**
 * Component removal, the mirror of addComponentCommand: do() destroys the
 * live component(s) and undo() re-applies the captured document JSON via
 * applyComponent. Removing a rigidBody cascades to the node's colliders and
 * character controller (both are meaningless without the body) and restores
 * the whole stack in canonical order (rigidBody → colliders → controller).
 */
export function removeComponentCommand(
    ctx: IEditorContext,
    nodeId: string,
    target: TComponentTarget
): IEditorCommand {
    let restore: TComponentJson[] | undefined
    const lightTypes = new Set(['directionalLight', 'pointLight', 'spotLight'])
    const captureJsons = (gameObject: IGameObject): TComponentJson[] => {
        const serialized = serializeComponents(
            gameObject,
            ctx.bindings,
            ctx.scene
        )
        switch (target.kind) {
            case 'rigidBody':
                return serialized.filter(
                    (json) =>
                        json.type === 'rigidBody' ||
                        json.type === 'collider' ||
                        json.type === 'characterController'
                )
            case 'collider': {
                const colliderJsons = serialized.filter(
                    (json) => json.type === 'collider'
                )
                const json = colliderJsons[target.index]
                return json ? [json] : []
            }
            case 'decal': {
                const decalJsons = serialized.filter(
                    (json) => json.type === 'decal'
                )
                const json = decalJsons[target.index]
                return json ? [json] : []
            }
            case 'light': {
                const lightJsons = serialized.filter((json) =>
                    lightTypes.has(json.type)
                )
                const json = lightJsons[target.index]
                return json ? [json] : []
            }
            case 'primitive':
                return serialized.filter((json) => json.type === 'primitive')
            case 'script': {
                const scripts = serialized.filter(
                    (json) => json.type === 'script'
                )
                const json = scripts[target.index]
                return json ? [json] : []
            }
            case 'audioListener':
                return serialized.filter(
                    (json) => json.type === 'audioListener'
                )
            case 'audioSource': {
                const sources = serialized.filter(
                    (json) => json.type === 'audioSource'
                )
                const json = sources[target.index]
                return json ? [json] : []
            }
        }
    }
    return {
        label: `remove ${target.kind}`,
        do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            if (!restore) {
                restore = captureJsons(gameObject)
            }
            switch (target.kind) {
                case 'rigidBody': {
                    const controller = ctx.bindings.controllerOf(gameObject.id)
                    if (controller) {
                        controller.destroy()
                        ctx.bindings.clearController(gameObject.id)
                        ctx.bindings.clearSetting(
                            gameObject.id,
                            'characterController'
                        )
                    }
                    // colliders first — they are registered on the body
                    for (const collider of gameObject.getComponents(
                        EntityTypes.collider
                    )) {
                        collider.destroy()
                    }
                    gameObject.getComponent(EntityTypes.rigidBody)?.destroy()
                    break
                }
                case 'collider': {
                    const colliders = gameObject.getComponents(
                        EntityTypes.collider
                    )
                    colliders[target.index]?.destroy()
                    break
                }
                case 'decal': {
                    const decal = gameObject.getComponents(EntityTypes.decal)[
                        target.index
                    ]
                    if (decal) {
                        // asset refs are document-side only; the shared
                        // material stays cached for undo and for other decals
                        ctx.bindings.clearDecalAssets(decal.id)
                        decal.destroy()
                    }
                    break
                }
                case 'light': {
                    const lights = gameObject.getComponents(EntityTypes.light)
                    const light = lights[target.index] as unknown as
                        { parent: IGameObject; destroy: () => void } | undefined
                    if (light) {
                        destroyLight(ctx.scene, light)
                    }
                    break
                }
                case 'primitive': {
                    const mesh = gameObject.getComponent(EntityTypes.mesh)
                    if (mesh) {
                        renderer.releaseMesh(mesh, ctx.scene)
                        mesh.destroy()
                    }
                    ctx.bindings.clearSetting(gameObject.id, 'primitive')
                    break
                }
                case 'script': {
                    gameObject
                        .getComponents(EntityTypes.script)
                        [target.index]?.destroy()
                    break
                }
                case 'audioListener': {
                    gameObject
                        .getComponent(EntityTypes.audioListener)
                        ?.destroy()
                    break
                }
                case 'audioSource': {
                    const source = gameObject.getComponents(
                        EntityTypes.audioSource
                    )[target.index]
                    if (source) {
                        AudioSourceGizmo.releaseSource(ctx.scene, source)
                        ctx.bindings.clearAudioAsset(source.id)
                        source.destroy()
                    }
                    break
                }
            }
            ctx.onNodesChanged([nodeId])
        },
        async undo() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject || !restore) {
                return
            }
            for (const json of restore) {
                await applyComponent(json, {
                    scene: ctx.scene,
                    node: gameObject,
                    bindings: ctx.bindings,
                    assetBase: ctx.assetBase,
                })
            }
            ctx.onNodesChanged([nodeId])
        },
    }
}

/** remove a light from its scene array + gizmo parts, then detach it */
function destroyLight(
    scene: IScene,
    light: { parent: IGameObject; destroy: () => void }
) {
    for (const array of [
        scene.directionalLights,
        scene.pointLights,
        scene.spotLights,
    ]) {
        const index = array.indexOf(light as never)
        if (index !== -1) {
            array.splice(index, 1)
            break
        }
    }
    LightGizmo.releaseLight(scene, light as never)
    light.destroy()
}

/**
 * Adds one or more components to a node as a SINGLE undoable step. The
 * add-component menu offers rigidBody, collider and the three lights;
 * model/camera/animator/controller come into existence through the create
 * menu (whole-node commands) instead. The array form is used by the
 * rigid-body entry, which auto-adds a default collider — a rapier body
 * without colliders has zero mass and would never react to gravity. Undo
 * removes the components in reverse order (collider before body).
 */
export function addComponentCommand(
    ctx: IEditorContext,
    nodeId: string,
    json: TComponentJson | TComponentJson[]
): IEditorCommand {
    const jsons = Array.isArray(json) ? json : [json]
    let createdLights: Array<{ parent: IGameObject; destroy: () => void }> = []
    const isLight = (type: string) =>
        type === 'directionalLight' ||
        type === 'pointLight' ||
        type === 'spotLight'
    return {
        label:
            jsons.length > 1
                ? `add ${jsons.map((item) => item.type).join(' + ')}`
                : `add ${jsons[0]!.type}`,
        async do() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            createdLights = []
            for (const item of jsons) {
                await applyComponent(item, {
                    scene: ctx.scene,
                    node: gameObject,
                    bindings: ctx.bindings,
                    assetBase: ctx.assetBase,
                })
                if (isLight(item.type)) {
                    const light = [
                        ...ctx.scene.directionalLights,
                        ...ctx.scene.pointLights,
                        ...ctx.scene.spotLights,
                    ]
                        .reverse()
                        .find(
                            (candidate) =>
                                candidate.parent === gameObject &&
                                !createdLights.includes(
                                    candidate as unknown as {
                                        parent: IGameObject
                                        destroy: () => void
                                    }
                                )
                        )
                    if (light) {
                        createdLights.push(
                            light as unknown as {
                                parent: IGameObject
                                destroy: () => void
                            }
                        )
                    }
                }
            }
            ctx.onNodesChanged([nodeId])
        },
        undo() {
            const gameObject = ctx.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) {
                return
            }
            for (let i = jsons.length - 1; i >= 0; i--) {
                const item = jsons[i]!
                switch (item.type) {
                    case 'rigidBody':
                        gameObject
                            .getComponent(EntityTypes.rigidBody)
                            ?.destroy()
                        break
                    case 'collider': {
                        const colliders = gameObject.getComponents(
                            EntityTypes.collider
                        )
                        colliders[colliders.length - 1]?.destroy()
                        break
                    }
                    case 'decal': {
                        // do() appended this command's decal, so the newest one
                        // on the node is the one to take back off
                        const decals = gameObject.getComponents(
                            EntityTypes.decal
                        )
                        const decal = decals[decals.length - 1]
                        if (decal) {
                            ctx.bindings.clearDecalAssets(decal.id)
                            decal.destroy()
                        }
                        break
                    }
                    case 'directionalLight':
                    case 'pointLight':
                    case 'spotLight': {
                        const light = createdLights.pop()
                        if (light) {
                            destroyLight(ctx.scene, light)
                        }
                        break
                    }
                    case 'primitive': {
                        const mesh = gameObject.getComponent(EntityTypes.mesh)
                        if (mesh) {
                            renderer.releaseMesh(mesh, ctx.scene)
                            mesh.destroy()
                        }
                        ctx.bindings.clearSetting(gameObject.id, 'primitive')
                        break
                    }
                    case 'script': {
                        const scripts = gameObject.getComponents(
                            EntityTypes.script
                        )
                        for (let i = scripts.length - 1; i >= 0; i--) {
                            if (scripts[i]!.asset === item.asset) {
                                scripts[i]!.destroy()
                                break
                            }
                        }
                        break
                    }
                    case 'audioListener': {
                        gameObject
                            .getComponent(EntityTypes.audioListener)
                            ?.destroy()
                        break
                    }
                    case 'audioSource': {
                        const sources = gameObject.getComponents(
                            EntityTypes.audioSource
                        )
                        for (let i = sources.length - 1; i >= 0; i--) {
                            if (
                                ctx.bindings.audioAssetOf(sources[i]!.id) ===
                                item.asset
                            ) {
                                AudioSourceGizmo.releaseSource(
                                    ctx.scene,
                                    sources[i]!
                                )
                                ctx.bindings.clearAudioAsset(sources[i]!.id)
                                sources[i]!.destroy()
                                break
                            }
                        }
                        break
                    }
                    default:
                        break
                }
            }
            ctx.onNodesChanged([nodeId])
        },
    }
}

export function instantiatePrefabCommand(
    ctx: IEditorContext,
    prefab: IPrefabDocument,
    parentNodeId: string | null
): IEditorCommand & { rootId: string } {
    const prepared = preparePrefabInstance(prefab, ctx.bindings, parentNodeId)
    const addAssets = () => {
        for (const [assetId, asset] of prepared.assets) {
            ctx.bindings.assets.set(assetId, structuredClone(asset))
        }
    }
    const removeAssets = () => {
        for (const assetId of prepared.addedAssetIds) {
            ctx.bindings.assets.delete(assetId)
        }
    }
    return {
        rootId: prepared.rootId,
        label: `instantiate ${prefab.meta.name}`,
        async do() {
            addAssets()
            try {
                for (const nodeJson of prepared.nodes) {
                    const parent =
                        (nodeJson.parent !== null
                            ? ctx.bindings.gameObjectByNodeId(nodeJson.parent)
                            : undefined) ?? ctx.scene.root
                    await instantiateNode(
                        ctx.scene,
                        nodeJson,
                        parent,
                        ctx.bindings,
                        ctx.assetBase
                    )
                }
            } catch (error) {
                const root = ctx.bindings.gameObjectByNodeId(prepared.rootId)
                if (root) {
                    deepUnbind(ctx.scene, ctx.bindings, root)
                    ctx.scene.destroyGameObject(root)
                }
                removeAssets()
                throw error
            }
            ctx.onNodesChanged(prepared.nodes.map((node) => node.id))
        },
        undo() {
            const root = ctx.bindings.gameObjectByNodeId(prepared.rootId)
            if (root) {
                deepUnbind(ctx.scene, ctx.bindings, root)
                ctx.scene.destroyGameObject(root)
            }
            removeAssets()
            ctx.onNodeRemoved(prepared.rootId)
            ctx.onNodesChanged()
        },
    }
}

/**
 * Default component payloads for the create/add menus (kept next to the
 * commands so both menus build identical JSON).
 */
export function defaultComponent(
    kind:
        | 'rigidBody'
        | 'colliderBox'
        | 'pointLight'
        | 'spotLight'
        | 'directionalLight'
): TComponentJson {
    switch (kind) {
        case 'rigidBody':
            return { type: 'rigidBody', bodyType: 'dynamic' }
        case 'colliderBox':
            return {
                type: 'collider',
                shape: { type: 'box', halfExtents: [0.5, 0.5, 0.5] },
                offset: [0, 0, 0],
                layers: { membership: 1, filter: 0xffff },
            }
        case 'pointLight':
            return {
                type: 'pointLight',
                color: [1, 1, 1],
                intensity: 1,
                position: [0, 0, 0],
                attenuationConstant: 1,
                attenuationLinear: 0.25,
                attenuationExponential: 0.25,
            }
        case 'spotLight':
            return {
                type: 'spotLight',
                color: [1, 1, 1],
                intensity: 1,
                position: [0, 0, 0],
                direction: [0, -1, 0],
                cutoff: 20,
                attenuationConstant: 1,
                attenuationLinear: 0.002,
                attenuationExponential: 0.002,
            }
        case 'directionalLight':
            return {
                type: 'directionalLight',
                color: [1, 1, 1],
                intensity: 1,
                direction: [0, -1, 0],
            }
    }
}
