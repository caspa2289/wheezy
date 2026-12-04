import {
    renderer,
    Scene,
    EntityTypes,
    type IScenePersistence,
    type PerspectiveCamera,
} from '@wheezy/engine'
import { applyDocument, type IApplyOptions } from './document/apply'
import { serializeScene } from './document/serialize'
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
export interface IDocumentSceneSnapshot {
    format: 'wheezy-scene-state/1'
    document: ISceneDocument
    scripts: Record<
        string,
        Record<string, { asset?: string; version: number; state: unknown }>
    >
}

export class RuntimeScene extends Scene {
    readonly bindings: DocumentBindings
    readonly persistence: IScenePersistence
    #drivers: FPSController[] = []
    #assetBase = '/project/'
    #defaultCamera: Scene['camera']

    constructor(
        glbCache?: Map<string, IModelPreloadData>,
        scriptLibrary?: ScriptLibrary
    ) {
        super()
        this.bindings = new DocumentBindings(glbCache, scriptLibrary)
        this.#defaultCamera = this.camera
        this.persistence = {
            captureState: () => this.captureState(),
            restoreState: (state) => this.restoreState(state),
        }
    }

    setAssetBase(assetBase: string) {
        this.#assetBase = assetBase
    }

    captureState(): IDocumentSceneSnapshot {
        const scripts: IDocumentSceneSnapshot['scripts'] = {}
        for (const [nodeId, gameObject] of this.bindings.nodeEntries()) {
            const states: Record<
                string,
                { asset?: string; version: number; state: unknown }
            > = {}
            let index = 0
            for (const component of gameObject.getComponents(
                EntityTypes.script
            )) {
                const behavior = component.behavior
                if (!behavior?.saveState) {
                    index++
                    continue
                }
                const key =
                    component.persistenceId ??
                    `${component.asset ?? 'script'}:${index}`
                states[key] = {
                    asset: component.asset,
                    version: component.definition.stateVersion ?? 1,
                    state: behavior.saveState(),
                }
                index++
            }
            if (Object.keys(states).length > 0) scripts[nodeId] = states
        }
        return {
            format: 'wheezy-scene-state/1',
            document: serializeScene(this, this.bindings),
            scripts,
        }
    }

    async restoreState(state: unknown) {
        const snapshot = state as IDocumentSceneSnapshot
        if (snapshot.format !== 'wheezy-scene-state/1') {
            throw new Error(
                `Unsupported scene state format '${snapshot.format}'`
            )
        }
        await this.replaceDocument(snapshot.document)
        for (const [nodeId, componentStates] of Object.entries(
            snapshot.scripts
        )) {
            const gameObject = this.bindings.gameObjectByNodeId(nodeId)
            if (!gameObject) continue
            let index = 0
            for (const component of gameObject.getComponents(
                EntityTypes.script
            )) {
                const key =
                    component.persistenceId ??
                    `${component.asset ?? 'script'}:${index}`
                const saved = componentStates[key]
                if (saved) {
                    const version = component.definition.stateVersion ?? 1
                    const state =
                        saved.version === version
                            ? saved.state
                            : component.definition.migrateState
                              ? component.definition.migrateState(
                                    saved.state,
                                    saved.version
                                )
                              : (() => {
                                    throw new Error(
                                        `Script '${component.asset ?? key}' cannot migrate state version ${saved.version} to ${version}`
                                    )
                                })()
                    this.scripts.setState(component, state)
                }
                index++
            }
        }
    }

    async replaceDocument(document: ISceneDocument) {
        for (const driver of this.#drivers) driver.destroy()
        this.#drivers.length = 0
        const roots = this.bindings
            .nodeEntries()
            .filter(
                ([, gameObject]) =>
                    this.objectManager.getObjectPath(gameObject)?.length === 2
            )
        for (const [, gameObject] of roots) {
            this.destroyGameObject(gameObject)
        }
        this.bindings.clear()
        this.environment = undefined
        await applyDocument(this, document, this.bindings, {
            assetBase: this.#assetBase,
        })
        this.camera = this.bindings.activeCamera ?? this.#defaultCamera
        this.attachDefaultControllers(document)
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
                        camera: this.bindings.activeCamera as
                            PerspectiveCamera | undefined,
                    })
                )
            }
        }
    }

    override activate(context: { data?: unknown; resumed: boolean }) {
        for (const driver of this.#drivers) driver.activate()
        super.activate(context)
    }

    override deactivate() {
        for (const driver of this.#drivers) driver.deactivate()
        super.deactivate()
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
 * Play mode and exports use this loader through document scene factories.
 */
export async function loadScene(
    document: ISceneDocument,
    options?: ILoadSceneOptions
): Promise<RuntimeScene> {
    const scene = new RuntimeScene(options?.glbCache, options?.scriptLibrary)
    scene.setAssetBase(options?.assetBase ?? '/project/')
    await scene.init()
    await applyDocument(scene, document, scene.bindings, options)
    const activeCamera = scene.bindings.activeCamera
    if (activeCamera) {
        scene.camera = activeCamera
    }
    scene.attachDefaultControllers(document)
    return scene
}
