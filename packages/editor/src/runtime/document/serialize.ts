import {
    type EntityID,
    type IGameObject,
    type IScene,
    renderer,
} from '@wheezy/engine'
import { type DocumentBindings } from './bindings'
import { serializeComponents } from './components'
import {
    EDITOR_VERSION,
    type IDocumentNode,
    type ISceneDocument,
    type TVec3Json,
    SCENE_FORMAT,
} from './types'

export interface ISerializeOptions {
    /**
     * subtree roots to skip entirely (the editor passes its `__editor`
     * rig/grid/gizmo root). Untracked objects are skipped anyway — this is
     * the explicit belt-and-braces variant.
     */
    exclude?: IGameObject[]
    /** document name for `meta.name` (defaults to the bindings' name) */
    name?: string
}

/**
 * Serializes a subtree rooted at `root` (INCLUSIVE) into document nodes,
 * parents before children. Only DocumentBindings-TRACKED GameObjects are
 * emitted, which automatically excludes editor-only objects and engine-
 * generated gizmo markers; upload-created model descendants are skipped via
 * the asset-owned set (they belong to the model's asset). Excluded subtrees
 * are not descended into.
 *
 * Used by `serializeScene` (whole tree) and by the editor's delete command
 * (undo fragments keep the ORIGINAL document ids so undo/redo round-trips).
 */
export function serializeNodeTree(
    scene: IScene,
    bindings: DocumentBindings,
    root: IGameObject,
    parentDocId: string | null,
    exclude?: Set<EntityID>
): IDocumentNode[] {
    const out: IDocumentNode[] = []
    collect(scene, bindings, root, parentDocId, exclude ?? new Set(), out)
    return out
}

function collect(
    scene: IScene,
    bindings: DocumentBindings,
    gameObject: IGameObject,
    parentDocId: string | null,
    exclude: Set<EntityID>,
    out: IDocumentNode[]
) {
    if (
        exclude.has(gameObject.id) ||
        !bindings.isTracked(gameObject.id) ||
        bindings.isAssetOwned(gameObject.id)
    ) {
        return
    }
    const docId = bindings.nodeId(gameObject)
    out.push({
        id: docId,
        name: gameObject.name,
        parent: parentDocId,
        transform: { matrix: Array.from(gameObject.transform.matrix) },
        components: serializeComponents(gameObject, bindings, scene),
    })
    const path = scene.objectManager.getObjectPath(gameObject)
    const content = path
        ? scene.objectManager.sceneTree.getNodeContentAt(path)
        : null
    content?.children?.forEach((childContent) => {
        collect(scene, bindings, childContent.gameObject, docId, exclude, out)
    })
}

/**
 * Serializes the live scene into the current scene-document format: every tracked
 * node under `scene.root` (DFS pre-order → parents before children), the
 * asset registry and the environment read back from the renderer globals.
 */
export function serializeScene(
    scene: IScene,
    bindings: DocumentBindings,
    options?: ISerializeOptions
): ISceneDocument {
    const exclude = new Set((options?.exclude ?? []).map((go) => go.id))
    const nodes: IDocumentNode[] = []

    const rootPath = scene.objectManager.getObjectPath(scene.root)
    const rootContent = rootPath
        ? scene.objectManager.sceneTree.getNodeContentAt(rootPath)
        : null
    rootContent?.children?.forEach((childContent) => {
        collect(scene, bindings, childContent.gameObject, null, exclude, nodes)
    })

    const ambient =
        scene.environment?.ambientColor ?? renderer.ambientLightColor
    const ambientColor: TVec3Json = [ambient[0]!, ambient[1]!, ambient[2]!]

    return {
        format: SCENE_FORMAT,
        meta: {
            name: options?.name ?? bindings.documentName,
            editorVersion: EDITOR_VERSION,
        },
        assets: Object.fromEntries(bindings.assets),
        environment: {
            skybox: bindings.skybox ? structuredClone(bindings.skybox) : null,
            ambient: {
                color: ambientColor,
                intensity:
                    scene.environment?.ambientIntensity ??
                    renderer.ambientLightIntensity,
            },
            exposure: scene.environment?.exposure ?? renderer.exposure,
            antiAliasing:
                scene.environment?.antiAliasing ?? renderer.antiAliasing,
        },
        nodes,
    }
}
