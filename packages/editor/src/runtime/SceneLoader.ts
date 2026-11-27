import { Scene } from '@wheezy/engine'
import { applyDocument, type IApplyOptions } from './document/apply'
import { DocumentBindings } from './document/bindings'
import { type ISceneDocument } from './document/types'
import { type IModelPreloadData } from '@wheezy/engine'
import { type ScriptLibrary } from './scripting/ScriptLibrary'

/**
 * The scene `loadScene` builds a document into — what play mode and exported
 * standalone apps run. `onRender` is a no-op (the base Scene THROWS when it
 * is not overridden); gameplay code drives its own per-frame logic through
 * the document's characterController nodes and their controllers, reachable
 * via `bindings.controllerOf(gameObjectId)`. No gizmo hooks are registered
 * (the Scene base registers none), so the play/exported view looks exactly
 * like the game.
 */
export class RuntimeScene extends Scene {
    readonly bindings: DocumentBindings

    constructor(
        glbCache?: Map<string, IModelPreloadData>,
        scriptLibrary?: ScriptLibrary
    ) {
        super()
        this.bindings = new DocumentBindings(glbCache, scriptLibrary)
    }

    override onRender(_dt: number) {
        // gameplay controllers are driven by their consumers; nothing to do
        // per frame at the scene level
    }
}

export interface ILoadSceneOptions extends IApplyOptions {
    /**
     * shared parsed-GLB cache — play mode passes the editor's cache so
     * entering play re-uploads to the GPU but never re-fetches/re-parses
     */
    glbCache?: Map<string, IModelPreloadData>
    scriptLibrary?: ScriptLibrary
}

/**
 * Builds a live scene from a supported scene document: constructs a
 * RuntimeScene, initializes it (physics world + storage defaults), applies
 * the document (assets, environment, nodes, components) and activates the
 * document's `active` camera when it has one (the constructor's default
 * ArcBallCamera otherwise). The caller assigns `engine.scene` and calls
 * `engine.render()`.
 *
 * Play mode uses this loader; export mirrors these semantics with standalone
 * engine calls and statically imported scripts.
 */
export async function loadScene(
    document: ISceneDocument,
    options?: ILoadSceneOptions
): Promise<RuntimeScene> {
    const scene = new RuntimeScene(options?.glbCache, options?.scriptLibrary)
    await scene.init()
    await applyDocument(scene, document, scene.bindings, options)
    const activeCamera = scene.bindings.activeCamera
    if (activeCamera) {
        scene.camera = activeCamera
    }
    return scene
}
