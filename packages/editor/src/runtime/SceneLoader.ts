import { renderer, Scene } from '@wheezy/engine'
import { applyDocument, type IApplyOptions } from './document/apply'
import { DocumentBindings } from './document/bindings'
import { type ISceneDocument } from './document/types'
import { type IModelPreloadData } from '@wheezy/engine'
import { type ScriptLibrary } from './scripting/ScriptLibrary'
import { FPSController } from './gameplay/FPSController'

/**
 * The scene `loadScene` builds a document into — what play mode and exported
 * standalone apps run. Document character controllers get their default FPS
 * input drivers here, mirroring exported projects. No gizmo hooks are
 * registered, so play mode contains only game content.
 */
export class RuntimeScene extends Scene {
    readonly bindings: DocumentBindings
    #drivers: FPSController[] = []

    constructor(
        glbCache?: Map<string, IModelPreloadData>,
        scriptLibrary?: ScriptLibrary
    ) {
        super()
        this.bindings = new DocumentBindings(glbCache, scriptLibrary)
    }

    attachDefaultControllers(document: ISceneDocument) {
        for (const node of document.nodes) {
            if (
                !node.components.some(
                    (component) => component.type === 'characterController'
                )
            ) {
                continue
            }
            const gameObject = this.bindings.gameObjectByNodeId(node.id)
            const character = gameObject
                ? this.bindings.controllerOf(gameObject.id)
                : undefined
            if (gameObject && character) {
                this.#drivers.push(
                    new FPSController({
                        canvas: renderer.context.canvas as HTMLCanvasElement,
                        gameObject,
                        character,
                    })
                )
            }
        }
    }

    override onRender(dt: number) {
        for (const driver of this.#drivers) {
            driver.update(dt)
        }
    }

    override dispose() {
        for (const driver of this.#drivers) {
            driver.destroy()
        }
        this.#drivers.length = 0
        super.dispose()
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
    scene.attachDefaultControllers(document)
    return scene
}
