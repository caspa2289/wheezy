import {
    type Camera,
    type EntityID,
    type IGameObject,
    type IDecalMaterial,
    type IModelPreloadData,
} from '@wheezy/engine'
import { type CharacterController } from '../gameplay/CharacterController'
import { ScriptLibrary } from '../scripting/ScriptLibrary'
import { type TAssetJson, type TComponentJson, type TSkyboxJson } from './types'

/** which image asset backs each channel of one decal's material */
export interface IDecalAssetRefs {
    baseColor?: string
    normal?: string
    metallicRoughness?: string
    emission?: string
}

/**
 * Live-scene ↔ document bookkeeping. The document is derived from the live
 * scene by walking the tree and reading components; this class holds what
 * cannot be recovered from the scene alone:
 *
 * - **node ids** — document uuids per GameObject (stable across save/load;
 *   engine entity ids are per-session). Only nodes TRACKED here are
 *   serialized, which automatically excludes editor-only objects (camera
 *   rig, grid, gizmos, pick proxies) and engine-generated gizmo markers.
 * - **model assets** — which GLB asset a model node was instantiated from,
 *   the uploaded root, and the set of upload-created descendant ids (skipped
 *   by the serializer — the skeleton belongs to the asset).
 * - **component settings** — applied JSON for components whose authored
 *   state is not fully recoverable from live objects (animator playback
 *   config, character-controller options).
 * - **decal asset refs** — which image asset backs each channel of a decal's
 *   material (the live `IDecalMaterial` only holds GPU textures).
 * - **asset registry / skybox / active camera / document name**.
 */
export class DocumentBindings {
    readonly assets = new Map<string, TAssetJson>()
    /**
     * parsed GLB preload data shared across applies/undos (keyed by canonical
     * asset URL) — an undo of a model delete must not re-fetch and re-parse the
     * (potentially huge) file. Play mode passes the EDITOR's cache in, so
     * entering play re-uploads to the GPU but never re-parses.
     */
    readonly glbCache: Map<string, IModelPreloadData>
    /**
     * decoded image bitmaps by canonical asset URL. Held across applies and
     * undos so re-applying a decal never re-fetches or re-decodes its maps.
     * These are CPU-side only — the GPU textures live in the materials below.
     */
    readonly imageCache = new Map<string, ImageBitmap>()
    /**
     * uploaded decal materials by canonical material key (asset refs +
     * factors), so ten decals painted with the same maps share ONE set of GPU
     * textures. Scoped to this bindings instance, i.e. to one scene session —
     * the owning `DecalSystem` destroys them with the scene.
     */
    readonly decalMaterials = new Map<string, IDecalMaterial>()
    readonly scriptLibrary: ScriptLibrary
    skybox: TSkyboxJson | null = null
    documentName = 'untitled'

    constructor(
        glbCache?: Map<string, IModelPreloadData>,
        scriptLibrary?: ScriptLibrary
    ) {
        this.glbCache = glbCache ?? new Map()
        this.scriptLibrary = scriptLibrary ?? new ScriptLibrary()
    }

    clear() {
        this.assets.clear()
        this.skybox = null
        this.documentName = 'untitled'
        this.#nodeIds.clear()
        this.#goByNodeId.clear()
        this.#modelAssets.clear()
        this.#audioAssets.clear()
        this.#decalAssets.clear()
        this.#modelRoots.clear()
        this.#assetOwned.clear()
        this.#settings.clear()
        this.#controllers.clear()
        this.#activeCamera = undefined
    }

    #nodeIds = new Map<EntityID, string>()
    #goByNodeId = new Map<string, IGameObject>()
    #modelAssets = new Map<EntityID, string>()
    #audioAssets = new Map<EntityID, string>()
    #decalAssets = new Map<EntityID, IDecalAssetRefs>()
    #modelRoots = new Map<EntityID, IGameObject>()
    #assetOwned = new Set<EntityID>()
    #settings = new Map<EntityID, Map<string, TComponentJson>>()
    #controllers = new Map<EntityID, CharacterController>()
    #activeCamera?: Camera

    bindNode(gameObject: IGameObject, nodeId: string) {
        this.#nodeIds.set(gameObject.id, nodeId)
        this.#goByNodeId.set(nodeId, gameObject)
    }

    /** the document id of a live GameObject, minting one when untracked */
    nodeId(gameObject: IGameObject): string {
        let id = this.#nodeIds.get(gameObject.id)
        if (id === undefined) {
            id = crypto.randomUUID()
            this.bindNode(gameObject, id)
        }
        return id
    }

    isTracked(gameObjectId: EntityID): boolean {
        return this.#nodeIds.has(gameObjectId)
    }

    /**
     * The document id of a live GameObject, or undefined when it is not a
     * tracked node. Unlike `nodeId()` this never mints an id, so it is safe to
     * probe arbitrary objects with (a collider hit, a subtree ancestor).
     */
    trackedNodeId(gameObjectId: EntityID): string | undefined {
        return this.#nodeIds.get(gameObjectId)
    }

    gameObjectByNodeId(nodeId: string): IGameObject | undefined {
        return this.#goByNodeId.get(nodeId)
    }

    /** every tracked document node: [nodeId, gameObject] */
    nodeEntries(): Array<[string, IGameObject]> {
        return [...this.#goByNodeId.entries()]
    }

    unbindNode(gameObject: IGameObject) {
        const nodeId = this.#nodeIds.get(gameObject.id)
        if (nodeId !== undefined) {
            this.#goByNodeId.delete(nodeId)
            this.#nodeIds.delete(gameObject.id)
        }
        this.#modelAssets.delete(gameObject.id)
        for (const componentId of gameObject.components.keys()) {
            this.#audioAssets.delete(componentId)
            this.#decalAssets.delete(componentId)
        }
        this.#modelRoots.delete(gameObject.id)
        this.#settings.delete(gameObject.id)
        this.#controllers.delete(gameObject.id)
        if (this.#activeCamera === gameObject) {
            this.#activeCamera = undefined
        }
    }

    setModelAsset(
        nodeGameObject: IGameObject,
        assetId: string,
        modelRoot: IGameObject
    ) {
        this.#modelAssets.set(nodeGameObject.id, assetId)
        this.#modelRoots.set(nodeGameObject.id, modelRoot)
    }

    modelAssetOf(gameObjectId: EntityID): string | undefined {
        return this.#modelAssets.get(gameObjectId)
    }

    setAudioAsset(sourceId: EntityID, assetId: string) {
        this.#audioAssets.set(sourceId, assetId)
    }

    audioAssetOf(sourceId: EntityID): string | undefined {
        return this.#audioAssets.get(sourceId)
    }

    clearAudioAsset(sourceId: EntityID) {
        this.#audioAssets.delete(sourceId)
    }

    setDecalAssets(decalId: EntityID, refs: IDecalAssetRefs) {
        this.#decalAssets.set(decalId, refs)
    }

    decalAssetsOf(decalId: EntityID): IDecalAssetRefs | undefined {
        return this.#decalAssets.get(decalId)
    }

    clearDecalAssets(decalId: EntityID) {
        this.#decalAssets.delete(decalId)
    }

    modelRootOf(gameObjectId: EntityID): IGameObject | undefined {
        return this.#modelRoots.get(gameObjectId)
    }

    /** mark an upload-created object so the serializer skips it */
    markAssetOwned(gameObject: IGameObject) {
        this.#assetOwned.add(gameObject.id)
    }

    unmarkAssetOwned(gameObjectId: EntityID) {
        this.#assetOwned.delete(gameObjectId)
    }

    isAssetOwned(gameObjectId: EntityID): boolean {
        return this.#assetOwned.has(gameObjectId)
    }

    setSetting(gameObjectId: EntityID, json: TComponentJson) {
        let byType = this.#settings.get(gameObjectId)
        if (!byType) {
            byType = new Map()
            this.#settings.set(gameObjectId, byType)
        }
        byType.set(json.type, json)
    }

    settingOf(
        gameObjectId: EntityID,
        type: string
    ): TComponentJson | undefined {
        return this.#settings.get(gameObjectId)?.get(type)
    }

    clearSetting(gameObjectId: EntityID, type: string) {
        this.#settings.get(gameObjectId)?.delete(type)
    }

    setController(gameObjectId: EntityID, controller: CharacterController) {
        this.#controllers.set(gameObjectId, controller)
    }

    clearController(gameObjectId: EntityID) {
        this.#controllers.delete(gameObjectId)
    }

    controllerOf(gameObjectId: EntityID): CharacterController | undefined {
        return this.#controllers.get(gameObjectId)
    }

    setActiveCamera(camera: Camera) {
        this.#activeCamera = camera
    }

    get activeCamera(): Camera | undefined {
        return this.#activeCamera
    }

    isActiveCamera(gameObject: IGameObject): boolean {
        return this.#activeCamera === gameObject
    }
}
