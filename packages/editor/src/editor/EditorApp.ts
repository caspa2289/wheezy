import {
    createAlbedoPipeline,
    createDeferredPipeline,
    engine,
    IndexedDbSaveStore,
    Profiler,
    renderer,
    type IRaycastHit,
    type RenderPipeline,
} from '@wheezy/engine'
import { mat4, vec3 } from 'wgpu-matrix'
import {
    applyDocument,
    applySkybox,
    createSingleSceneProject,
    createPrefabDocument,
    createProjectSceneId,
    duplicateSceneDocument,
    normalizeProjectDocument,
    PROJECT_FILE,
    registerDocumentScenes,
    type DocumentBindings,
    type IPrefabDocument,
    type IProjectDocument,
    type IProjectSceneJson,
    type ISceneDocument,
    type RuntimeScene,
    serializeNodeTree,
    serializeScene,
    type TComponentJson,
    type TPrimitiveKind,
    type TSkyboxFace,
    type TSkyboxJson,
    validatePrefab,
} from '../runtime'
import { CommandStack } from './commands/CommandStack'
import {
    addComponentCommand,
    createNodeCommand,
    deleteNodeCommand,
    instantiatePrefabCommand,
    type ICreateNodeSpec,
    type IEditorContext,
    removeComponentCommand,
    renameNodeCommand,
    reparentNodeCommand,
    setAudioSourceAssetCommand,
    setDecalAssetCommand,
    setPropertyCommand,
    setTransformCommand,
} from './commands/operations'
import { EditorScene } from './EditorScene'
import { SelectionBox } from './gizmos/SelectionBox'
import {
    TransformGizmo,
    type TGizmoAxis,
    type TGizmoSpace,
    type TTransformTool,
} from './gizmos/TransformGizmo'
import { Picker } from './picking/Picker'
import {
    computeNodeAabb,
    EDITOR_PICK_LAYERS,
    GAME_PICK_LAYERS,
    GIZMO_PICK_LAYERS,
    PickProxies,
} from './picking/PickProxies'
import { screenRay } from './picking/screenRay'
import {
    ASSET_DRAG_MIME,
    AssetsPanel,
    readAssetDrag,
    type IAssetDragData,
} from './ui/assets'
import { showConfirmDialog, showTextDialog } from './ui/dialogs'
import { HierarchyPanel, SCENE_SELECTION } from './ui/hierarchy'
import { InspectorPanel, defaultDecalJson } from './ui/inspector'
import { ScenesPanel } from './ui/scenes'
import {
    buildEditorUi,
    type EditorUi,
    type TResolutionChoice,
} from './ui/shell'

export type TEditorMode = 'edit' | 'play'

/** loaded when no `?scene=` param is given; a 404 leaves the scene empty */
const DEFAULT_SCENE_PATH = 'scenes/default.wheezy.json'
const ASSET_BASE = '/project/'
type WorldPosition = [number, number, number]

const prefabFileName = (name: string) =>
    `${name.trim().replace(/[^a-zA-Z0-9_-]+/g, '-') || 'prefab'}.wheezy.prefab.json`

const translationMatrix = (x: number, y: number, z: number): number[] => {
    const matrix = mat4.identity()
    matrix[12] = x
    matrix[13] = y
    matrix[14] = z
    return Array.from(matrix)
}

/**
 * The editor application: owns the EditorScene (the live scene being
 * edited), the DOM panels, the selection/picking state and the undo/redo
 * command stack. Booted from the package's `index.ts` after `initEngine`
 * resolved.
 *
 * Document flow: a project manifest selects the active scene (legacy
 * `?scene=<project-relative path>` remains supported; default
 * `scenes/default.wheezy.json`) loads a `*.wheezy.json` into the EditorScene
 * at boot; Save (File menu / Ctrl+S) serializes the live scene back to its
 * manifest path. The Profiler is play-mode-only here — it is
 * despawned at boot (edit-mode gizmos run on the editor's own syncers).
 */
export class EditorApp {
    readonly scene: EditorScene
    readonly commands = new CommandStack()

    #canvas: HTMLCanvasElement
    #ui: EditorUi
    #mode: TEditorMode = 'edit'
    #loaded = false
    #busy = false
    #editPipeline?: RenderPipeline
    #runtimePipeline?: RenderPipeline
    #statusOverride?: string
    #project!: IProjectDocument
    #activeSceneId = 'default'
    #documents = new Map<string, ISceneDocument>()
    #dirty = false

    #proxies: PickProxies
    #picker: Picker
    #selectionBox: SelectionBox
    #gizmo: TransformGizmo
    #tool: TTransformTool = 'translate'
    #gizmoDragging = false
    /** decal paint mode: viewport clicks add a decal instead of selecting */
    #paintDecals = false
    /** image asset the paint brush uses, set by dropping one into the viewport */
    #paintAssetId?: string
    /** render-resolution override — session-only, never written to a document */
    #resolution: TResolutionChoice = { kind: 'scale', scale: 1 }
    #resolutionObserver?: ResizeObserver
    #renderSizeLabel = 'native'
    #hierarchy: HierarchyPanel
    #inspector: InspectorPanel
    #scenes?: ScenesPanel
    #assets: AssetsPanel
    #selection: string | null = null
    #nameCounters = new Map<string, number>()

    constructor(canvas: HTMLCanvasElement) {
        this.#canvas = canvas
        this.scene = new EditorScene(canvas)

        this.#ui = buildEditorUi({
            onMode: (mode) => {
                void this.setMode(mode)
            },
            onSave: () => {
                void this.save()
            },
            onSaveAll: () => {
                void this.saveAll()
            },
            onExport: () => {
                void this.exportScene()
            },
            onStatus: (message) => this.#updateStatus(message, true),
            onImportModel: () => this.#assets.importModel(),
            onImportScript: () => this.#assets.importScript(),
            onImportAudio: () => this.#assets.importAudio(),
            onImportImage: () => this.#assets.importImage(),
            onNewScript: () => this.#assets.newScript(),
            onUndo: () => {
                void this.commands.undo()
            },
            onRedo: () => {
                void this.commands.redo()
            },
            onTool: (tool) => this.setTool(tool),
            onToggleLightGizmos: () => {
                this.scene.showLightGizmos = !this.scene.showLightGizmos
                this.#syncGizmoToggles()
            },
            onToggleColliderGizmos: () => {
                this.scene.showColliderGizmos = !this.scene.showColliderGizmos
                this.#syncGizmoToggles()
            },
            onToggleCameraGizmos: () => {
                this.scene.showCameraGizmos = !this.scene.showCameraGizmos
                this.#syncGizmoToggles()
            },
            onToggleAudioGizmos: () => {
                this.scene.showAudioGizmos = !this.scene.showAudioGizmos
                this.#syncGizmoToggles()
            },
            onToggleDecalGizmos: () => {
                this.scene.showDecalGizmos = !this.scene.showDecalGizmos
                this.#syncGizmoToggles()
            },
            onToggleGizmoSpace: () => {
                this.#gizmo.setSpace(
                    this.#gizmo.space === 'world' ? 'local' : 'world'
                )
                this.#syncGizmoSpace()
            },
            onTogglePipeline: () => this.#togglePipeline(),
            onTogglePaintDecals: () => this.togglePaintDecals(),
            onResolutionChoice: (choice) => {
                void this.setResolution(choice)
            },
        })

        this.#proxies = new PickProxies(
            this.scene,
            this.scene.editorRoot,
            this.scene.bindings
        )
        this.#selectionBox = new SelectionBox(this.scene, this.scene.editorRoot)
        this.#gizmo = new TransformGizmo(
            this.scene,
            this.scene.bindings,
            this.scene.editorRoot,
            canvas
        )
        this.#picker = new Picker(
            this.scene,
            canvas,
            this.#proxies,
            {
                onSelect: (nodeId) => {
                    // picking is an edit-mode affordance — during play the
                    // viewport shows the runtime scene, not the edit scene; a
                    // gizmo drag in progress swallows the click
                    if (this.#mode === 'edit' && !this.#gizmoDragging) {
                        this.select(nodeId)
                    }
                },
            },
            {
                gizmoProxiesVisible: () =>
                    this.scene.showLightGizmos ||
                    this.scene.showCameraGizmos ||
                    this.scene.showAudioGizmos,
            }
        )

        // gizmo handle dragging: LMB-down on a handle takes precedence over
        // click-selection (the Picker's 4px slop also suppresses its click
        // once the drag moves); the drag writes the live matrix for preview
        // and commits ONE undoable command on pointer-up
        canvas.addEventListener('pointerdown', (evt) => {
            if (this.#mode !== 'edit' || evt.button !== 0 || !this.#selection) {
                return
            }
            const axis = this.#gizmo.pickHandle(evt.clientX, evt.clientY)
            if (axis && this.#gizmo.beginDrag(axis, evt.clientX, evt.clientY)) {
                this.#gizmoDragging = true
            }
        })
        window.addEventListener('pointermove', (evt) => {
            if (this.#gizmoDragging) {
                this.#gizmo.updateDrag(evt.clientX, evt.clientY)
            }
        })
        window.addEventListener('pointerup', () => {
            if (!this.#gizmoDragging) {
                return
            }
            this.#gizmoDragging = false
            const result = this.#gizmo.endDrag()
            const nodeId = this.#selection
            if (result && nodeId) {
                void this.commands.execute(
                    setTransformCommand(
                        this.#createContext(),
                        nodeId,
                        result.to,
                        result.from
                    )
                )
            } else if (nodeId) {
                this.select(nodeId)
            }
        })

        canvas.addEventListener('dragover', (event) => {
            if (
                this.#mode === 'edit' &&
                event.dataTransfer?.types.includes(ASSET_DRAG_MIME)
            ) {
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
            }
        })
        canvas.addEventListener('drop', (event) => {
            const asset = readAssetDrag(event.dataTransfer)
            if (!asset || this.#mode !== 'edit') {
                return
            }
            event.preventDefault()
            void this.dropAsset(asset, null, event.clientX, event.clientY)
        })

        const context = this.#createContext()
        this.#hierarchy = new HierarchyPanel(
            document.getElementById('editor-hierarchy')!,
            {
                selected: () => this.#selection,
                select: (nodeId) => this.select(nodeId),
                rename: (nodeId, name) =>
                    void this.commands.execute(
                        renameNodeCommand(context, nodeId, name)
                    ),
                remove: (nodeId) => void this.deleteNode(nodeId),
                reparent: (nodeId, newParentId) =>
                    void this.commands.execute(
                        reparentNodeCommand(context, nodeId, newParentId)
                    ),
                savePrefab: (nodeId) => {
                    void this.savePrefab(nodeId)
                },
                dropAsset: (asset, targetNodeId) => {
                    void this.dropAsset(asset, targetNodeId)
                },
                create: (kind, assetId) => this.#create(kind, assetId),
                modelAssets: () =>
                    [...this.scene.bindings.assets.entries()]
                        .filter(([, asset]) => asset.kind === 'glb')
                        .map(([id, asset]) => ({
                            id,
                            path: asset.kind === 'glb' ? asset.path : '',
                        })),
            }
        )
        this.#inspector = new InspectorPanel(
            document.getElementById('editor-inspector-body')!,
            {
                rename: (nodeId, name) =>
                    void this.commands.execute(
                        renameNodeCommand(context, nodeId, name)
                    ),
                remove: (nodeId) => void this.deleteNode(nodeId),
                setProperty: (nodeId, componentLabel, schema, value) =>
                    void this.commands.execute(
                        setPropertyCommand(
                            context,
                            nodeId,
                            componentLabel,
                            schema,
                            value
                        )
                    ),
                addComponent: (nodeId, json) => {
                    const components = Array.isArray(json) ? json : [json]
                    if (
                        components.some((component) =>
                            [
                                'directionalLight',
                                'pointLight',
                                'spotLight',
                            ].includes(component.type)
                        )
                    ) {
                        this.scene.showLightGizmos = true
                        this.#syncGizmoToggles()
                    }
                    if (
                        components.some(
                            (component) => component.type === 'audioSource'
                        )
                    ) {
                        this.scene.showAudioGizmos = true
                        this.#syncGizmoToggles()
                    }
                    void this.commands.execute(
                        addComponentCommand(context, nodeId, json)
                    )
                },
                removeComponent: (nodeId, target) =>
                    void this.commands.execute(
                        removeComponentCommand(context, nodeId, target)
                    ),
                setAudioAsset: (nodeId, sourceIndex, assetId) => {
                    void this.commands.execute(
                        setAudioSourceAssetCommand(
                            context,
                            nodeId,
                            sourceIndex,
                            assetId
                        )
                    )
                },
                setDecalAsset: (nodeId, decalIndex, channel, assetId) => {
                    void this.commands.execute(
                        setDecalAssetCommand(
                            context,
                            nodeId,
                            decalIndex,
                            channel,
                            assetId
                        )
                    )
                },
                setSkybox: (skybox) => this.setSkybox(skybox),
                uploadSkyboxFace: (face) => this.uploadSkyboxFace(face),
                openScript: (assetId) => {
                    void this.openScript(assetId)
                },
            }
        )
        this.#scenes = new ScenesPanel(
            document.getElementById('editor-scene-list')!,
            {
                open: (sceneId) => {
                    void this.openScene(sceneId)
                },
                create: () => {
                    void this.createScene()
                },
                playProject: () => {
                    void this.playProject()
                },
                duplicate: (sceneId) => {
                    void this.#withActiveScene(sceneId, () =>
                        this.duplicateActiveScene()
                    )
                },
                delete: (sceneId) => {
                    void this.#withActiveScene(sceneId, () =>
                        this.deleteActiveScene()
                    )
                },
                setStartup: (sceneId) => {
                    void this.setStartupScene(sceneId)
                },
            }
        )
        this.#assets = new AssetsPanel(
            document.getElementById('editor-assets')!,
            this.scene.bindings,
            {
                openScript: (assetId) => {
                    void this.openScript(assetId)
                },
                registerAsset: (assetId, path, kind) => {
                    if (!this.scene.bindings.assets.has(assetId)) {
                        this.scene.bindings.assets.set(assetId, { kind, path })
                    }
                },
                onChanged: (message) => {
                    this.#dirty = true
                    this.#refreshAll()
                    this.#updateStatus(message, true)
                },
            }
        )

        this.commands.onChange = () => {
            this.#ui.setUndoState(this.commands.canUndo, this.commands.canRedo)
            if (this.#loaded) this.#dirty = true
        }

        window.addEventListener('beforeunload', (event) => {
            if (this.#dirty) event.preventDefault()
        })
        window.addEventListener('keydown', (evt) => {
            // Escape is the play-mode exit — the editor chrome (including the
            // STOP button) is hidden while playing
            if (evt.code === 'Escape') {
                if (this.#mode === 'play') {
                    evt.preventDefault()
                    void this.setMode('edit')
                }
                return
            }
            if (this.#isTypingTarget(evt.target) || this.#mode !== 'edit') {
                return
            }
            if ((evt.ctrlKey || evt.metaKey) && evt.code === 'KeyS') {
                evt.preventDefault()
                void this.save()
            } else if ((evt.ctrlKey || evt.metaKey) && evt.code === 'KeyZ') {
                evt.preventDefault()
                void (evt.shiftKey
                    ? this.commands.redo()
                    : this.commands.undo())
            } else if ((evt.ctrlKey || evt.metaKey) && evt.code === 'KeyY') {
                evt.preventDefault()
                void this.commands.redo()
            } else if (evt.code === 'Delete' || evt.code === 'Backspace') {
                if (this.#selection && this.#selection !== SCENE_SELECTION) {
                    evt.preventDefault()
                    void this.deleteNode(this.#selection)
                }
            } else if (!evt.ctrlKey && !evt.metaKey && !evt.altKey) {
                switch (evt.code) {
                    case 'KeyW':
                        this.setTool('translate')
                        break
                    case 'KeyE':
                        this.setTool('rotate')
                        break
                    case 'KeyR':
                        this.setTool('scale')
                        break
                    case 'KeyF':
                        this.frameSelection()
                        break
                    default:
                        break
                }
            }
        })
    }

    get mode(): TEditorMode {
        return this.#mode
    }

    get canvas(): HTMLCanvasElement {
        return this.#canvas
    }

    get bindings(): DocumentBindings {
        return this.scene.bindings
    }

    get selection(): string | null {
        return this.#selection
    }

    /** the live play-mode scene (undefined outside play) */
    get runtimeScene(): RuntimeScene | undefined {
        return this.#mode === 'play'
            ? (engine.scenes.active as RuntimeScene | undefined)
            : undefined
    }

    get project(): IProjectDocument {
        return this.#project
    }

    get activeSceneId(): string {
        return this.#activeSceneId
    }

    /** true once the boot-time document load (if any) has finished */
    get loaded(): boolean {
        return this.#loaded
    }

    async start() {
        await this.scene.init()
        engine.scene = this.scene
        // the profiler is play-mode-only in the editor — the HUD and its
        // sampling add nothing while authoring (edit-mode gizmos run on the
        // editor's own syncers, not the Profiler flags)
        Profiler.despawn()
        // the transform gizmo follows the selection and keeps a constant
        // screen size — synced every frame after the camera rig moves
        this.scene.onEditorFrame = () => {
            this.#gizmo.sync(this.scene.camera)
        }
        this.#ui.setMode(this.#mode)
        this.#ui.setTool(this.#tool)
        this.#syncGizmoToggles()
        this.#syncGizmoSpace()
        this.#syncPipelineMode()
        // the editor owns resizing (initEngine gets autoResize: false), so the
        // observer is also what applies the initial native size
        this.#observeResolution()
        this.#applyResolution()
        this.scene.cameraRig.onSpeedChange = (speed) => {
            this.#ui.setStatus(`camera speed: ${speed.toFixed(2)}`)
        }
        engine.render()

        // dev-only hook for headless CDP verification (mirrors the demos'
        // __wheezy* hooks)
        const app = this
        ;(globalThis as Record<string, unknown>).__wheezyEditor = {
            app,
            scene: this.scene,
            bindings: this.scene.bindings,
            mode: () => app.mode,
            loaded: () => app.loaded,
            selection: () => app.selection,
            runtime: () => app.runtimeScene,
            setMode: (mode: TEditorMode) => app.setMode(mode),
            serialize: () => app.serialize(),
            save: () => app.save(),
            exportScene: () => app.exportScene(),
            openScene: (sceneId: string) => app.openScene(sceneId),
            playProject: () => app.playProject(),
            select: (nodeId: string | null) => app.select(nodeId),
            pickAt: (x: number, y: number) => app.pickAtScreen(x, y),
            paintDecals: (on: boolean) => {
                if (app.paintDecals !== on) {
                    app.togglePaintDecals()
                }
            },
            paintingDecals: () => app.paintDecals,
            setPaintAsset: (assetId: string | undefined) => {
                app.paintAssetId = assetId
            },
            paintDecalAt: (x: number, y: number) => app.paintDecalAt(x, y),
            resolution: () => app.resolution,
            renderSize: () => app.renderSize,
            renderSizePixels: () => app.renderSizePixels,
            setResolution: (choice: TResolutionChoice) =>
                app.setResolution(choice),
            createNode: (spec: ICreateNodeSpec) => app.createNode(spec),
            savePrefab: (nodeId?: string) => app.savePrefab(nodeId),
            instantiatePrefab: (path: string, parentNodeId?: string | null) =>
                app.instantiatePrefab(path, parentNodeId),
            dropAsset: (
                asset: IAssetDragData,
                targetNodeId?: string | null,
                clientX?: number,
                clientY?: number
            ) => app.dropAsset(asset, targetNodeId, clientX, clientY),
            openScript: (assetId: string) => app.openScript(assetId),
            assignScript: (assetId: string, nodeId?: string) =>
                app.assignScript(assetId, nodeId),
            deleteNode: (nodeId: string) => app.deleteNode(nodeId),
            rename: (nodeId: string, name: string) => app.rename(nodeId, name),
            reparent: (nodeId: string, parentId: string | null) =>
                app.reparent(nodeId, parentId),
            setNodeMatrix: (nodeId: string, matrix: number[]) =>
                app.setNodeMatrix(nodeId, matrix),
            undo: () => app.commands.undo(),
            redo: () => app.commands.redo(),
            commands: app.commands,
            proxyCount: () => app.#proxies.count,
            tool: () => app.#tool,
            setTool: (tool: TTransformTool) => app.setTool(tool),
            gizmoSpace: () => app.#gizmo.space,
            setGizmoSpace: (space: TGizmoSpace) => {
                app.#gizmo.setSpace(space)
                app.#syncGizmoSpace()
            },
            gizmoHandleScreen: (axis: TGizmoAxis) =>
                app.#gizmo.handleScreenPosition(axis),
            frameSelection: () => app.frameSelection(),
            applyDocument,
            serializeNodeTree,
        }

        await this.#loadBootDocument()
        this.#refreshAll()
        this.#updateStatus()
    }

    async setMode(mode: TEditorMode) {
        if (mode === this.#mode || this.#busy || !this.#loaded) {
            return
        }
        this.#busy = true
        try {
            if (mode === 'play') {
                await this.#enterPlay()
            } else {
                await this.#exitPlay()
            }
        } finally {
            this.#busy = false
        }
    }

    async playProject() {
        if (this.#mode !== 'edit' || this.#busy || !this.#loaded) return
        this.#busy = true
        try {
            await this.#enterPlay(true)
        } finally {
            this.#busy = false
        }
    }

    /**
     * PLAY: register every project scene with the engine SceneManager and boot
     * a fresh runtime session from cached documents. The edit scene stays alive
     * and untouched in memory. The profiler is play-mode-only, so it spawns here.
     */
    async #enterPlay(fromStartup = false) {
        this.#documents.set(this.#activeSceneId, this.serialize())
        this.scene.bindings.scriptLibrary.invalidate()
        registerDocumentScenes(engine.scenes, this.#project.scenes, {
            assetBase: ASSET_BASE,
            scriptLibrary: this.scene.bindings.scriptLibrary,
            glbCache: this.scene.bindings.glbCache,
            document: (sceneId) => this.#documents.get(sceneId),
        })
        engine.saves.configure({
            projectId: this.#project.id,
            projectVersion: '1',
            store: new IndexedDbSaveStore(this.#project.id),
        })
        const sceneId = fromStartup
            ? this.#project.startupScene
            : this.#activeSceneId
        this.#editPipeline = renderer.pipeline
        renderer.setPipeline(
            this.#runtimePipeline ??
                createDeferredPipeline({}, renderer.antiAliasing),
            { disposePrevious: false }
        )
        await engine.scenes.change(sceneId)
        this.#mode = 'play'
        Profiler.spawn()
        this.scene.cameraRig.detach()
        this.#gizmo.hide()
        this.#ui.setMode('play')
        this.#updateStatus()
    }

    async #exitPlay() {
        await engine.scenes.clear()
        engine.session.clear()
        this.#runtimePipeline = renderer.pipeline
        renderer.setPipeline(
            this.#editPipeline ??
                createAlbedoPipeline({}, renderer.antiAliasing),
            { disposePrevious: false }
        )
        this.#syncPipelineMode()
        this.#mode = 'edit'
        Profiler.despawn()
        engine.scene = this.scene
        renderer.applySceneEnvironment(this.scene.environment)
        this.scene.cameraRig.attach()
        this.#ui.setMode('edit')
        this.#refreshAll()
        this.#updateStatus()
    }

    /** serializes the live scene (skipping the `__editor` subtree) */
    serialize(): ISceneDocument {
        return serializeScene(this.scene, this.scene.bindings, {
            exclude: [this.scene.editorRoot],
            name: this.scene.bindings.documentName,
        })
    }

    async setSkybox(skybox: TSkyboxJson | null): Promise<void> {
        try {
            await applySkybox(
                skybox,
                this.scene.bindings,
                ASSET_BASE,
                this.scene
            )
            this.#dirty = true
            this.#updateStatus('skybox updated', true)
        } catch (error) {
            console.error('wheezy editor: skybox update failed', error)
            this.#updateStatus(`skybox update FAILED (${String(error)})`, true)
            throw error
        }
    }

    async uploadSkyboxFace(face: TSkyboxFace): Promise<void> {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'image/*'
        input.style.display = 'none'
        document.body.append(input)
        const selection = new Promise<File | null>((resolve) => {
            input.addEventListener(
                'change',
                () => resolve(input.files?.[0] ?? null),
                { once: true }
            )
            input.addEventListener('cancel', () => resolve(null), {
                once: true,
            })
        })
        input.click()
        const file = await selection
        input.remove()
        if (!file) {
            return
        }
        const format = file.name.split('.').pop()?.toLowerCase() ?? ''
        if (!/^[a-z0-9]+$/.test(format)) {
            this.#updateStatus('skybox image needs a file extension', true)
            return
        }

        const current = this.scene.bindings.skybox
        const currentAssetId =
            current?.mode === 'cubemap' ? current.asset : undefined
        const currentAsset = currentAssetId
            ? this.scene.bindings.assets.get(currentAssetId)
            : undefined
        const cubemap =
            currentAsset?.kind === 'cubemap' ? currentAsset : undefined
        if (cubemap && cubemap.format !== format) {
            this.#updateStatus(
                `use .${cubemap.format} for every cubemap face`,
                true
            )
            return
        }

        const assetId =
            currentAssetId ??
            `${this.scene.bindings.documentName || 'scene'}-skybox`
        const directory =
            this.scene.bindings.documentName
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, '-') || 'scene'
        const basePath =
            cubemap?.basePath ?? `assets/skyboxes/${directory}/skybox`
        const relative = `${basePath}_${face}.${format}`
        const encodedPath = relative
            .split('/')
            .map(encodeURIComponent)
            .join('/')
        try {
            const response = await fetch(`/project/${encodedPath}`, {
                method: 'PUT',
                body: await file.arrayBuffer(),
            })
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`)
            }
            this.scene.bindings.assets.set(assetId, {
                kind: 'cubemap',
                basePath,
                format,
            })
            const faces = ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const
            const availability = await Promise.all(
                faces.map(async (name) => {
                    const response = await fetch(
                        `/project/${basePath}_${name}.${format}`,
                        { method: 'HEAD' }
                    )
                    return response.ok
                })
            )
            if (availability.every(Boolean)) {
                await this.setSkybox({ mode: 'cubemap', asset: assetId })
            }
            this.#updateStatus(`uploaded ${face} skybox face`, true)
        } catch (error) {
            console.error('wheezy editor: skybox face upload failed', error)
            this.#updateStatus(`skybox upload FAILED (${String(error)})`, true)
        }
    }

    /** writes the active document to its manifest path */
    async save(): Promise<boolean> {
        if (this.#mode !== 'edit' || !this.#project) return false
        const entry = this.#project.scenes.find(
            (scene) => scene.id === this.#activeSceneId
        )
        if (!entry) return false
        const document = this.serialize()
        document.meta.name = entry.name
        try {
            const path = entry.path.split('/').map(encodeURIComponent).join('/')
            const response = await fetch(`/project/${path}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(document, null, 2),
            })
            if (!response.ok) {
                this.#updateStatus(
                    `save FAILED (HTTP ${response.status})`,
                    true
                )
                return false
            }
            this.#documents.set(entry.id, document)
            this.#dirty = false
        } catch (error) {
            this.#updateStatus(`save FAILED (${String(error)})`, true)
            return false
        }
        this.#updateStatus(`saved ${entry.name}`, true)
        return true
    }

    async saveProject(): Promise<boolean> {
        if (!this.#project) return false
        try {
            const response = await fetch(`${ASSET_BASE}${PROJECT_FILE}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(this.#project, null, 2),
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return true
        } catch (error) {
            this.#updateStatus(`project save FAILED (${String(error)})`, true)
            return false
        }
    }

    async saveAll() {
        const saved = await this.save()
        return (await this.saveProject()) && saved
    }

    async openScene(sceneId: string): Promise<boolean> {
        if (
            this.#mode !== 'edit' ||
            this.#busy ||
            sceneId === this.#activeSceneId
        ) {
            return sceneId === this.#activeSceneId
        }
        const entry = this.#project.scenes.find((scene) => scene.id === sceneId)
        if (!entry) return false
        this.#busy = true
        try {
            if (this.#dirty && !(await this.save())) return false
            this.#documents.set(this.#activeSceneId, this.serialize())
            const document = await this.#fetchDocument(entry)
            await this.#replaceEditDocument(entry, document)
            return true
        } catch (error) {
            this.#updateStatus(`scene open FAILED (${String(error)})`, true)
            return false
        } finally {
            this.#busy = false
        }
    }

    async #withActiveScene<T>(
        sceneId: string,
        action: () => Promise<T>
    ): Promise<T | undefined> {
        if (this.#mode !== 'edit') return undefined
        if (
            sceneId !== this.#activeSceneId &&
            !(await this.openScene(sceneId))
        ) {
            return undefined
        }
        return action()
    }

    async createScene(name?: string): Promise<string | null> {
        if (this.#mode !== 'edit') return null
        const sceneName =
            name ??
            (await showTextDialog({
                title: 'New scene',
                label: 'Scene name',
                value: 'Scene',
            }))
        if (!sceneName?.trim()) return null
        const id = createProjectSceneId(
            sceneName,
            this.#project.scenes.map((scene) => scene.id)
        )
        const document: ISceneDocument = {
            format: 'wheezy-scene/3',
            meta: { name: sceneName, editorVersion: '0.1.0' },
            assets: {},
            environment: {
                skybox: null,
                ambient: { color: [1, 1, 1], intensity: 1 },
                exposure: 1,
                antiAliasing: 'fxaa',
            },
            nodes: [],
        }
        this.#project.scenes.push({
            id,
            name: sceneName,
            path: `scenes/${id}.wheezy.json`,
            persistence: 'snapshot',
        })
        this.#documents.set(id, document)
        if (!(await this.saveProject()) || !(await this.openScene(id))) {
            return null
        }
        await this.save()
        return id
    }

    async duplicateActiveScene(name?: string): Promise<string | null> {
        if (this.#mode !== 'edit') return null
        const sceneName =
            name ??
            (await showTextDialog({
                title: 'Duplicate scene',
                label: 'Scene name',
                value: `${this.scene.bindings.documentName} copy`,
            }))
        if (!sceneName?.trim()) return null
        const id = createProjectSceneId(
            sceneName,
            this.#project.scenes.map((scene) => scene.id)
        )
        const document = duplicateSceneDocument(this.serialize(), sceneName)
        this.#project.scenes.push({
            id,
            name: sceneName,
            path: `scenes/${id}.wheezy.json`,
            persistence: 'snapshot',
        })
        this.#documents.set(id, document)
        if (!(await this.saveProject()) || !(await this.openScene(id))) {
            return null
        }
        await this.save()
        return id
    }

    async deleteActiveScene(): Promise<boolean> {
        if (this.#project.scenes.length <= 1 || this.#mode !== 'edit') {
            return false
        }
        const current = this.#project.scenes.find(
            (scene) => scene.id === this.#activeSceneId
        )
        if (!current) return false
        const confirmed = await showConfirmDialog({
            title: 'Delete scene',
            message: `Delete scene '${current.name}' from the project?`,
            confirmLabel: 'Delete',
            danger: true,
        })
        if (!confirmed) return false
        const index = this.#project.scenes.indexOf(current)
        const fallback = this.#project.scenes[index === 0 ? 1 : index - 1]!
        this.#project.scenes.splice(index, 1)
        this.#documents.delete(current.id)
        if (this.#project.startupScene === current.id) {
            this.#project.startupScene = fallback.id
        }
        this.#dirty = false
        if (!(await this.openScene(fallback.id))) return false
        return this.saveProject()
    }

    async setStartupScene(sceneId: string) {
        if (!this.#project.scenes.some((scene) => scene.id === sceneId)) {
            return false
        }
        this.#project.startupScene = sceneId
        const saved = await this.saveProject()
        this.#syncScenesPanel()
        return saved
    }

    #syncScenesPanel() {
        this.#scenes?.refresh(
            this.#project?.scenes.map((scene) => ({
                ...scene,
                active: scene.id === this.#activeSceneId,
                startup: scene.id === this.#project.startupScene,
                dirty: scene.id === this.#activeSceneId && this.#dirty,
            })) ?? []
        )
    }

    async #replaceEditDocument(
        entry: IProjectSceneJson,
        document: ISceneDocument
    ) {
        const roots = this.scene.bindings
            .nodeEntries()
            .filter(
                ([, gameObject]) =>
                    this.scene.objectManager.getObjectPath(gameObject)
                        ?.length === 2
            )
        for (const [, gameObject] of roots) {
            this.scene.destroyGameObject(gameObject)
        }
        this.scene.bindings.clear()
        this.scene.environment = undefined
        this.#activeSceneId = entry.id
        await applyDocument(this.scene, document, this.scene.bindings, {
            assetBase: ASSET_BASE,
        })
        this.scene.bindings.documentName = entry.name
        this.commands.clear()
        this.select(null)
        this.#dirty = false
        this.#statusOverride = undefined
        renderer.applySceneEnvironment(this.scene.environment)
        window.history.replaceState(
            null,
            '',
            `?scene=${encodeURIComponent(entry.id)}`
        )
        this.#refreshAll()
    }

    /**
     * Exports every manifest scene and its referenced assets as a standalone
     * static webapp via the dev server's `/__export` route.
     */
    async exportScene(): Promise<string | null> {
        if (this.#mode !== 'edit') {
            return null
        }
        this.#documents.set(this.#activeSceneId, this.serialize())
        try {
            const documents = Object.fromEntries(
                await Promise.all(
                    this.#project.scenes.map(
                        async (scene) =>
                            [
                                scene.id,
                                await this.#fetchDocument(scene),
                            ] as const
                    )
                )
            )
            const response = await fetch('/__export', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ project: this.#project, documents }),
            })
            if (!response.ok) {
                this.#updateStatus(
                    `export FAILED (HTTP ${response.status})`,
                    true
                )
                return null
            }
            const result = (await response.json()) as { dir: string }
            this.#updateStatus(`exported → ${result.dir}`, true)
            return result.dir
        } catch (error) {
            this.#updateStatus(`export FAILED (${String(error)})`, true)
            return null
        }
    }

    // ---------- selection & picking ----------

    select(nodeId: string | null) {
        if (nodeId === SCENE_SELECTION) {
            // the scene pseudo-node: environment properties, no gizmos
            this.#selection = SCENE_SELECTION
            this.#hierarchy.setSelected(SCENE_SELECTION)
            this.#selectionBox.hide()
            this.#gizmo.hide()
            this.#inspector.showScene(this.scene.bindings)
            this.#updateStatus()
            return
        }
        if (
            nodeId !== null &&
            !this.scene.bindings.gameObjectByNodeId(nodeId)
        ) {
            nodeId = null
        }
        this.#selection = nodeId
        this.#hierarchy.setSelected(nodeId)
        if (nodeId === null) {
            this.#selectionBox.hide()
            this.#gizmo.hide()
        } else {
            const gameObject = this.scene.bindings.gameObjectByNodeId(nodeId)!
            this.#selectionBox.show(
                computeNodeAabb(this.scene, this.scene.bindings, gameObject)
            )
            this.#gizmo.show(nodeId)
        }
        this.#inspector.show(this.scene, this.scene.bindings, nodeId)
        this.#updateStatus()
    }

    setTool(tool: TTransformTool) {
        if (this.#tool === tool) {
            return
        }
        this.#tool = tool
        this.#gizmo.setTool(tool)
        this.#ui.setTool(tool)
    }

    /** moves the editor camera to fit the selection's AABB (F key) */
    frameSelection() {
        if (!this.#selection) {
            return
        }
        const gameObject = this.scene.bindings.gameObjectByNodeId(
            this.#selection
        )
        if (!gameObject) {
            return
        }
        const aabb = computeNodeAabb(
            this.scene,
            this.scene.bindings,
            gameObject
        )
        const center = vec3.scale(
            vec3.add(aabb.min, aabb.max, vec3.create()),
            0.5,
            vec3.create()
        )
        const radius = Math.max(
            0.5,
            vec3.len(vec3.sub(aabb.max, aabb.min, vec3.create())) / 2
        )
        const camera = this.scene.camera
        const halfFovRadians = (camera.fov * Math.PI) / 360
        const distance =
            (radius / Math.sin(halfFovRadians)) * 1.2 + radius * 0.5
        // keep the current view direction: slide along the camera's back axis
        const back = camera.back
        const position = camera.position
        vec3.set(
            center[0]! + back[0]! * distance,
            center[1]! + back[1]! * distance,
            center[2]! + back[2]! * distance,
            position
        )
    }

    pickAtScreen(clientX: number, clientY: number): string | null {
        if (this.#mode !== 'edit') {
            return null
        }
        // paint mode replaces selection: the click adds a decal instead
        if (this.#paintDecals) {
            void this.paintDecalAt(clientX, clientY)
            return null
        }
        const nodeId = this.#picker.pickAt(clientX, clientY)
        this.select(nodeId)
        return nodeId
    }

    // ---------- commands (public for the UI and headless tests) ----------
    // every mutation is edit-mode-only: a play session runs on a separate
    // runtime scene and the edit scene must stay exactly as authored

    createNode(spec: ICreateNodeSpec): Promise<void> {
        if (this.#mode !== 'edit') {
            return Promise.resolve()
        }
        return this.commands.execute(
            createNodeCommand(this.#createContext(), spec)
        )
    }

    deleteNode(nodeId: string): Promise<void> {
        if (this.#mode !== 'edit') {
            return Promise.resolve()
        }
        return this.commands.execute(
            deleteNodeCommand(this.#createContext(), nodeId)
        )
    }

    rename(nodeId: string, name: string): Promise<void> {
        if (this.#mode !== 'edit') {
            return Promise.resolve()
        }
        return this.commands.execute(
            renameNodeCommand(this.#createContext(), nodeId, name)
        )
    }

    reparent(nodeId: string, newParentId: string | null): Promise<void> {
        if (this.#mode !== 'edit') {
            return Promise.resolve()
        }
        return this.commands.execute(
            reparentNodeCommand(this.#createContext(), nodeId, newParentId)
        )
    }

    setNodeMatrix(nodeId: string, matrix: number[]): Promise<void> {
        if (this.#mode !== 'edit') {
            return Promise.resolve()
        }
        return this.commands.execute(
            setTransformCommand(this.#createContext(), nodeId, matrix)
        )
    }

    async dropAsset(
        asset: IAssetDragData,
        targetNodeId: string | null = null,
        clientX?: number,
        clientY?: number
    ): Promise<string | null> {
        if (this.#mode !== 'edit' || this.commands.busy) {
            return null
        }
        let parentNodeId =
            targetNodeId === SCENE_SELECTION ? null : targetNodeId
        let position: WorldPosition | undefined
        if (clientX !== undefined && clientY !== undefined) {
            const target = this.#viewportDropTarget(clientX, clientY)
            parentNodeId = target.parentNodeId
            position = target.position
        }

        if (asset.kind === 'script') {
            if (!parentNodeId) {
                this.#updateStatus('drop scripts onto a scene object', true)
                return null
            }
            if (!this.#registerDroppedAsset(asset)) {
                return null
            }
            return (await this.assignScript(asset.assetId!, parentNodeId))
                ? parentNodeId
                : null
        }
        if (asset.kind === 'model') {
            if (!this.#registerDroppedAsset(asset)) {
                return null
            }
            const screenDrop = clientX !== undefined && clientY !== undefined
            return this.#create(
                'model',
                asset.assetId,
                screenDrop ? null : parentNodeId,
                position
            )
        }
        if (asset.kind === 'audio') {
            if (!parentNodeId) {
                this.#updateStatus('drop audio onto a scene object', true)
                return null
            }
            if (!this.#registerDroppedAsset(asset)) {
                return null
            }
            await this.commands.execute(
                addComponentCommand(this.#createContext(), parentNodeId, {
                    type: 'audioSource',
                    asset: asset.assetId!,
                    enabled: true,
                    playOnAwake: true,
                    spatial: true,
                })
            )
            return parentNodeId
        }
        if (asset.kind === 'image') {
            // an image becomes the decal paint brush — the decal itself is
            // placed by clicking a surface in paint mode, or through the
            // inspector's "Add Component → Decal: <asset>"
            this.#registerDroppedAsset(asset)
            return null
        }
        return this.instantiatePrefab(asset.path, parentNodeId, position)
    }

    #registerDroppedAsset(asset: IAssetDragData): boolean {
        if (
            (asset.kind !== 'model' &&
                asset.kind !== 'script' &&
                asset.kind !== 'audio' &&
                asset.kind !== 'image') ||
            !asset.assetId
        ) {
            this.#updateStatus(`asset '${asset.path}' has no asset id`, true)
            return false
        }
        if (!this.scene.bindings.assets.has(asset.assetId)) {
            this.scene.bindings.assets.set(
                asset.assetId,
                asset.kind === 'model'
                    ? { kind: 'glb', path: asset.path }
                    : asset.kind === 'script'
                      ? { kind: 'script', path: asset.path }
                      : asset.kind === 'image'
                        ? { kind: 'image', path: asset.path }
                        : { kind: 'audio', path: asset.path }
            )
        }
        if (asset.kind === 'image') {
            // an image dropped into the viewport becomes the decal paint brush
            this.#paintAssetId = asset.assetId
            this.#updateStatus(
                `image '${asset.path}' registered — it is now the decal paint brush`,
                true
            )
        }
        return true
    }

    #viewportDropTarget(
        clientX: number,
        clientY: number
    ): {
        parentNodeId: string | null
        position: WorldPosition
    } {
        const ray = screenRay(this.scene, this.#canvas, clientX, clientY, {
            origin: vec3.create(),
            direction: vec3.create(),
        })
        if (!ray) {
            return { parentNodeId: null, position: [0, 0, 0] }
        }
        const layers = [
            ...(this.scene.showLightGizmos || this.scene.showCameraGizmos
                ? [GIZMO_PICK_LAYERS]
                : []),
            EDITOR_PICK_LAYERS,
        ]
        let parentNodeId: string | null = null
        let hitPoint: WorldPosition | undefined
        for (const layer of layers) {
            const hit = this.scene.physics.raycast(
                ray.origin,
                ray.direction,
                1000,
                { layers: { ...layer } }
            )
            if (!hit) {
                continue
            }
            hitPoint = [hit.point[0]!, hit.point[1]!, hit.point[2]!]
            const nodeId = this.#proxies.nodeIdFor(hit.gameObject.id)
            if (nodeId) {
                parentNodeId = nodeId
                break
            }
        }
        if (hitPoint) {
            return { parentNodeId, position: hitPoint }
        }
        const distance =
            Math.abs(ray.direction[1]!) > 1e-6
                ? -ray.origin[1]! / ray.direction[1]!
                : -1
        const alongRay = distance > 0 ? distance : 5
        const point = vec3.addScaled(
            ray.origin,
            ray.direction,
            alongRay,
            vec3.create()
        )
        return {
            parentNodeId: null,
            position: [point[0]!, point[1]!, point[2]!],
        }
    }

    #localMatrixAtPosition(
        position: WorldPosition,
        parentNodeId: string | null,
        source: number[]
    ): number[] {
        const world = new Float32Array(source)
        world[12] = position[0]
        world[13] = position[1]
        world[14] = position[2]
        const parent = parentNodeId
            ? this.scene.bindings.gameObjectByNodeId(parentNodeId)
            : undefined
        if (!parent) {
            return Array.from(world)
        }
        const parentWorld = this.scene.objectManager.resolveWorldMatrix(
            parent,
            new Float32Array(16)
        )
        return Array.from(mat4.multiply(mat4.inverse(parentWorld), world))
    }

    async assignScript(assetId: string, nodeId?: string): Promise<boolean> {
        const targetId = nodeId ?? this.#selection
        if (
            this.#mode !== 'edit' ||
            this.commands.busy ||
            !targetId ||
            targetId === SCENE_SELECTION ||
            !this.scene.bindings.gameObjectByNodeId(targetId)
        ) {
            this.#updateStatus(
                'select a scene node before assigning a script',
                true
            )
            return false
        }
        const asset = this.scene.bindings.assets.get(assetId)
        if (!asset || asset.kind !== 'script') {
            this.#updateStatus(`unknown script asset '${assetId}'`, true)
            return false
        }
        try {
            await this.commands.execute(
                addComponentCommand(this.#createContext(), targetId, {
                    type: 'script',
                    asset: assetId,
                    enabled: true,
                })
            )
            this.select(targetId)
            this.#updateStatus(`attached ${assetId}`, true)
            return true
        } catch (error) {
            console.error('wheezy editor: script assignment failed', error)
            this.#updateStatus(
                `script assignment FAILED (${String(error)})`,
                true
            )
            return false
        }
    }

    async openScript(assetId: string): Promise<boolean> {
        const asset = this.scene.bindings.assets.get(assetId)
        if (!asset || asset.kind !== 'script') {
            return false
        }
        try {
            const response = await fetch('/__open-script', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ path: asset.path }),
            })
            if (!response.ok) {
                throw new Error(await response.text())
            }
            this.#updateStatus(`opened ${asset.path}`, true)
            return true
        } catch (error) {
            this.#updateStatus(`open script FAILED (${String(error)})`, true)
            return false
        }
    }

    async savePrefab(nodeId?: string): Promise<string | null> {
        const targetId = nodeId ?? this.#selection
        if (
            this.#mode !== 'edit' ||
            !targetId ||
            targetId === SCENE_SELECTION
        ) {
            return null
        }
        const gameObject = this.scene.bindings.gameObjectByNodeId(targetId)
        if (!gameObject) {
            return null
        }
        try {
            const prefab = createPrefabDocument(
                this.scene,
                this.scene.bindings,
                gameObject,
                gameObject.name
            )
            const path = `prefabs/${prefabFileName(gameObject.name)}`
            const response = await fetch(`/project/${path}`, {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(prefab, null, 2),
            })
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`)
            }
            await this.#assets.refresh()
            this.#updateStatus(`saved prefab ${gameObject.name}`, true)
            return path
        } catch (error) {
            this.#updateStatus(`prefab save FAILED (${String(error)})`, true)
            return null
        }
    }

    async instantiatePrefab(
        path: string,
        parentNodeId?: string | null,
        position?: WorldPosition
    ): Promise<string | null> {
        if (this.#mode !== 'edit' || this.commands.busy) {
            return null
        }
        try {
            const response = await fetch(`${ASSET_BASE}${path}`)
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`)
            }
            const prefab = validatePrefab(
                (await response.json()) as IPrefabDocument
            )
            const parent =
                parentNodeId !== undefined
                    ? parentNodeId
                    : this.#selection && this.#selection !== SCENE_SELECTION
                      ? this.#selection
                      : null
            if (position) {
                const root = prefab.nodes[0]!
                root.transform.matrix = this.#localMatrixAtPosition(
                    position,
                    parent,
                    root.transform.matrix
                )
            }
            if (
                prefab.nodes.some((node) =>
                    node.components.some((component) =>
                        [
                            'directionalLight',
                            'pointLight',
                            'spotLight',
                        ].includes(component.type)
                    )
                )
            ) {
                this.scene.showLightGizmos = true
                this.#syncGizmoToggles()
            }
            if (
                prefab.nodes.some((node) =>
                    node.components.some(
                        (component) => component.type === 'camera'
                    )
                )
            ) {
                this.scene.showCameraGizmos = true
                this.#syncGizmoToggles()
            }
            const command = instantiatePrefabCommand(
                this.#createContext(),
                prefab,
                parent
            )
            await this.commands.execute(command)
            this.select(command.rootId)
            this.#updateStatus(`instantiated ${prefab.meta.name}`, true)
            return command.rootId
        } catch (error) {
            console.error('wheezy editor: prefab instantiation failed', error)
            this.#updateStatus(`prefab FAILED (${String(error)})`, true)
            return null
        }
    }

    // ---------- create menu ----------

    async #create(
        kind: string,
        assetId?: string,
        parentNodeId: string | null = null,
        position?: WorldPosition
    ): Promise<string | null> {
        if (this.#mode !== 'edit') {
            return null
        }
        const spec: ICreateNodeSpec & { components: TComponentJson[] } = {
            name: this.#uniqueName(kind),
            nodeId: crypto.randomUUID(),
            parentNodeId,
            components: [],
        }
        if (kind === 'empty') {
            spec.matrix = translationMatrix(0, 0.5, 0)
        } else if (kind.startsWith('primitive:')) {
            spec.matrix = translationMatrix(0, 0.5, 0)
            spec.components.push({
                type: 'primitive',
                kind: kind.slice('primitive:'.length) as TPrimitiveKind,
            })
        } else if (kind.startsWith('light:')) {
            const lightKind = kind.slice('light:'.length)
            spec.name = this.#uniqueName(
                lightKind === 'directional'
                    ? 'Directional Light'
                    : lightKind === 'point'
                      ? 'Point Light'
                      : 'Spot Light'
            )
            spec.matrix = translationMatrix(0, 2, 0)
            spec.components.push(
                lightKind === 'directional'
                    ? {
                          type: 'directionalLight',
                          color: [1, 1, 1],
                          intensity: 1,
                          direction: [0, -1, 0],
                      }
                    : lightKind === 'point'
                      ? {
                            type: 'pointLight',
                            color: [1, 1, 1],
                            intensity: 1,
                            position: [0, 0, 0],
                            attenuationConstant: 1,
                            attenuationLinear: 0.25,
                            attenuationExponential: 0.25,
                        }
                      : {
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
            )
        } else if (kind === 'camera') {
            spec.name = this.#uniqueName('Camera')
            spec.matrix = translationMatrix(0, 1.6, 4)
            spec.components.push({
                type: 'camera',
                active: false,
                fov: 72,
                zNear: 0.1,
                zFar: 1000,
            })
        } else if (kind === 'audioSource') {
            spec.name = this.#uniqueName('Audio Source')
            spec.matrix = translationMatrix(0, 1, 0)
            spec.components.push({
                type: 'audioSource',
                enabled: true,
                playOnAwake: true,
                spatial: true,
                volume: 1,
            })
        } else if (kind === 'ground') {
            spec.name = this.#uniqueName('Ground')
            spec.matrix = translationMatrix(0, -0.5, 0)
            spec.components.push(
                { type: 'rigidBody', bodyType: 'static' },
                {
                    type: 'collider',
                    shape: { type: 'box', halfExtents: [10, 0.5, 10] },
                    offset: [0, 0, 0],
                    layers: { membership: 2, filter: 0xffff },
                }
            )
        } else if (kind === 'model') {
            if (!assetId) {
                return null
            }
            spec.name = this.#uniqueName(assetId)
            spec.matrix = translationMatrix(0, 0, 0)
            spec.components.push({ type: 'model', asset: assetId })
        } else {
            return null
        }
        if (position) {
            spec.matrix = this.#localMatrixAtPosition(
                position,
                parentNodeId,
                spec.matrix ?? translationMatrix(0, 0, 0)
            )
        }
        if (kind.startsWith('light:')) {
            this.scene.showLightGizmos = true
            this.#syncGizmoToggles()
        } else if (kind === 'camera') {
            this.scene.showCameraGizmos = true
            this.#syncGizmoToggles()
        } else if (kind === 'audioSource') {
            this.scene.showAudioGizmos = true
            this.#syncGizmoToggles()
        }
        const createdId = spec.nodeId!
        await this.createNode(spec)
        this.select(createdId)
        return createdId
    }

    #uniqueName(base: string): string {
        const normalized = base.startsWith('primitive:')
            ? base
                  .slice('primitive:'.length)
                  .replace(/^\w/, (char) => char.toUpperCase())
            : base
        const count = this.#nameCounters.get(normalized) ?? 0
        this.#nameCounters.set(normalized, count + 1)
        return count === 0 ? normalized : `${normalized} (${count})`
    }

    // ---------- document loading ----------

    async #loadBootDocument() {
        const param = new URLSearchParams(window.location.search).get('scene')
        try {
            const manifestResponse = await fetch(`${ASSET_BASE}${PROJECT_FILE}`)
            if (manifestResponse.ok) {
                this.#project = normalizeProjectDocument(
                    (await manifestResponse.json()) as IProjectDocument
                )
            } else {
                const path = param ?? DEFAULT_SCENE_PATH
                this.#project = createSingleSceneProject(path)
            }
            const requested = param
                ? this.#project.scenes.find(
                      (scene) => scene.id === param || scene.path === param
                  )
                : undefined
            if (param && !requested && manifestResponse.ok) {
                this.#project = createSingleSceneProject(param)
            }
            const entry =
                requested ??
                this.#project.scenes.find(
                    (scene) => scene.id === this.#project.startupScene
                )!
            this.#activeSceneId = entry.id
            let document: ISceneDocument
            try {
                document = await this.#fetchDocument(entry)
            } catch (error) {
                if (entry.path !== DEFAULT_SCENE_PATH) throw error
                document = {
                    format: 'wheezy-scene/3',
                    meta: { name: entry.name, editorVersion: '0.1.0' },
                    assets: {},
                    environment: {},
                    nodes: [],
                }
                this.#documents.set(entry.id, document)
            }
            await applyDocument(this.scene, document, this.scene.bindings, {
                assetBase: ASSET_BASE,
            })
            this.scene.bindings.documentName = entry.name
            renderer.applySceneEnvironment(this.scene.environment)
            engine.saves.configure({
                projectId: this.#project.id,
                store: new IndexedDbSaveStore(this.#project.id),
            })
        } catch (error) {
            console.error('wheezy editor: scene load failed', error)
            this.#statusOverride = `scene load FAILED: ${String(error)}`
        } finally {
            this.#loaded = true
        }
    }

    async #fetchDocument(entry: IProjectSceneJson) {
        const cached = this.#documents.get(entry.id)
        if (cached) return cached
        const response = await fetch(`${ASSET_BASE}${entry.path}`)
        if (!response.ok) {
            throw new Error(
                `Scene '${entry.id}' fetch failed (HTTP ${response.status})`
            )
        }
        const document = (await response.json()) as ISceneDocument
        this.#documents.set(entry.id, document)
        return document
    }

    // ---------- refresh plumbing ----------

    #createContext(): IEditorContext {
        return {
            scene: this.scene,
            bindings: this.scene.bindings,
            assetBase: ASSET_BASE,
            onNodesChanged: (nodeIds) => this.#onNodesChanged(nodeIds),
            onNodeRemoved: (nodeId) => this.#onNodeRemoved(nodeId),
        }
    }

    #onNodesChanged(nodeIds?: string[]) {
        this.scene.environment ??= {}
        this.scene.environment.ambientColor = vec3.clone(
            renderer.ambientLightColor
        )
        this.scene.environment.ambientIntensity = renderer.ambientLightIntensity
        this.scene.environment.exposure = renderer.exposure
        this.scene.environment.antiAliasing = renderer.antiAliasing
        if (nodeIds) {
            for (const nodeId of nodeIds) {
                this.#proxies.updateNode(nodeId)
            }
        } else {
            this.#proxies.rebuild()
        }
        this.#hierarchy.refresh(this.scene, this.scene.bindings)
        if (this.#selection === SCENE_SELECTION) {
            this.#inspector.showScene(this.scene.bindings)
        } else if (
            this.#selection &&
            this.scene.bindings.gameObjectByNodeId(this.#selection)
        ) {
            const gameObject = this.scene.bindings.gameObjectByNodeId(
                this.#selection
            )!
            this.#selectionBox.show(
                computeNodeAabb(this.scene, this.scene.bindings, gameObject)
            )
            this.#inspector.show(
                this.scene,
                this.scene.bindings,
                this.#selection
            )
        }
        this.#updateStatus()
    }

    #onNodeRemoved(nodeId: string) {
        if (this.#selection === nodeId) {
            this.select(null)
        }
    }

    #refreshAll() {
        this.#proxies.rebuild()
        this.#hierarchy.refresh(this.scene, this.scene.bindings)
        void this.#assets.refresh()
        // re-runs the selection visuals (selection box + transform gizmo +
        // inspector) for whatever is selected after a mode switch
        this.select(this.#selection)
        this.#ui.setUndoState(this.commands.canUndo, this.commands.canRedo)
    }

    #syncGizmoToggles() {
        this.#ui.setGizmoToggles(
            this.scene.showLightGizmos,
            this.scene.showColliderGizmos,
            this.scene.showCameraGizmos,
            this.scene.showAudioGizmos,
            this.scene.showDecalGizmos
        )
    }

    #syncGizmoSpace() {
        this.#ui.setGizmoSpace(this.#gizmo.space)
    }

    #syncPipelineMode() {
        this.#ui.setPipelineMode(
            renderer.pipeline.geometryVariant === 'unlit'
                ? 'albedo'
                : 'deferred'
        )
    }

    #togglePipeline() {
        const albedo = renderer.pipeline.geometryVariant !== 'unlit'
        renderer.setPipeline(
            albedo
                ? createAlbedoPipeline({}, renderer.antiAliasing)
                : createDeferredPipeline({}, renderer.antiAliasing)
        )
        this.#syncPipelineMode()
        this.#updateStatus(
            albedo ? 'Pipeline: albedo' : 'Pipeline: full lighting',
            true
        )
    }

    #isTypingTarget(target: EventTarget | null) {
        const tag = (target as HTMLElement | null)?.tagName
        return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
    }

    // ---------- render resolution ----------

    /** the active resolution choice */
    get resolution(): TResolutionChoice {
        return this.#resolution
    }

    /** the backing-store size now in effect, for the status bar and tests */
    get renderSize(): string {
        return this.#renderSizeLabel
    }

    /** backing-store width/height currently applied to the canvas */
    get renderSizePixels(): { width: number; height: number } {
        return { width: this.#canvas.width, height: this.#canvas.height }
    }

    async setResolution(choice: TResolutionChoice) {
        if (choice.kind !== 'custom') {
            this.#resolution = choice
            this.#applyResolution()
            return
        }
        const answer = await showTextDialog({
            title: 'Custom render resolution',
            label: 'Width x height in pixels',
            value:
                this.#resolution.kind === 'absolute'
                    ? `${this.#resolution.width}x${this.#resolution.height}`
                    : '1920x1080',
        })
        if (!answer) {
            return
        }
        const parsed = /^\s*(\d{1,5})\s*[x×*,]\s*(\d{1,5})\s*$/.exec(answer)
        if (!parsed) {
            this.#updateStatus(
                `invalid resolution '${answer.trim()}' — expected e.g. 1920x1080`,
                true
            )
            return
        }
        this.#resolution = {
            kind: 'absolute',
            width: Number(parsed[1]),
            height: Number(parsed[2]),
        }
        this.#applyResolution()
    }

    /**
     * Applies the current resolution choice to the canvas backing store.
     *
     * Scale mode leaves the canvas filling the window, so its CSS aspect always
     * matches the backing store. Absolute mode letterboxes the canvas to the
     * target aspect — that is not cosmetic: `screenRay` unprojects through the
     * canvas's CSS rect while `Camera.resize` builds the projection from the
     * backing store, so a mismatch would silently put picking, gizmo drags and
     * decal painting in the wrong place.
     */
    #applyResolution() {
        const canvas = this.#canvas
        const dpr = window.devicePixelRatio || 1
        const viewWidth = Math.max(1, document.body.clientWidth)
        const viewHeight = Math.max(1, document.body.clientHeight)
        let width: number
        let height: number
        let label: string
        if (this.#resolution.kind === 'absolute') {
            width = Math.max(1, Math.round(this.#resolution.width))
            height = Math.max(1, Math.round(this.#resolution.height))
            const fit = Math.min(viewWidth / width, viewHeight / height)
            canvas.style.width = `${Math.max(1, Math.round(width * fit))}px`
            canvas.style.height = `${Math.max(1, Math.round(height * fit))}px`
            // `position: fixed; inset: 0` plus auto margins centres the
            // letterboxed canvas in the viewport
            canvas.style.margin = 'auto'
            label = `${width}×${height}`
        } else {
            // 'custom' is turned into an absolute size by setResolution before
            // it can reach here; fall back to native defensively
            const scale =
                this.#resolution.kind === 'scale' ? this.#resolution.scale : 1
            width = Math.max(1, Math.round(viewWidth * dpr * scale))
            height = Math.max(1, Math.round(viewHeight * dpr * scale))
            canvas.style.width = ''
            canvas.style.height = ''
            canvas.style.margin = ''
            label =
                scale === 1
                    ? `native ${width}×${height}`
                    : `${scale}× → ${width}×${height}`
        }
        renderer.resize(width, height)
        this.#renderSizeLabel = label
        this.#ui.setResolution(this.#resolution, label)
        this.#updateStatus()
    }

    /**
     * Re-applies the resolution on every layout change. The editor passes
     * `autoResize: false` to `initEngine`, so the engine's own observer (which
     * would force CSS × devicePixelRatio and undo an absolute target) stays out
     * of the way. Observing `document.body` rather than the canvas avoids a
     * feedback loop: the canvas is fixed-position in both modes, so resizing it
     * never changes the body's layout box.
     */
    #observeResolution() {
        this.#resolutionObserver?.disconnect()
        this.#resolutionObserver = new ResizeObserver(() =>
            this.#applyResolution()
        )
        this.#resolutionObserver.observe(document.body)
    }

    // ---------- decal painting ----------

    /** toggles viewport paint mode: clicks add a decal instead of selecting */
    togglePaintDecals() {
        this.#paintDecals = !this.#paintDecals
        this.#ui.setPaintDecals(this.#paintDecals)
        if (!this.#paintDecals) {
            this.#updateStatus('Paint decals: off', true)
            return
        }
        // no explicit brush chosen yet → adopt the project's first image asset,
        // so the first click paints something recognizable rather than a bare
        // white patch
        this.#paintAssetId ??= [...this.scene.bindings.assets].find(
            ([, asset]) => asset.kind === 'image'
        )?.[0]
        // decals blend into the G-buffer, which only the deferred pipeline has
        if (renderer.pipeline.geometryVariant === 'unlit') {
            this.#updateStatus(
                'Paint decals: ON — but albedo/unlit has no decal pass: click the pipeline (eye) toggle for full lighting first',
                true
            )
            return
        }
        this.#updateStatus(
            `Paint decals: ON — brush: ${this.#paintAssetId ?? 'white patch'}; click a surface (precision follows its collider)`,
            true
        )
    }

    get paintDecals() {
        return this.#paintDecals
    }

    /** the image asset the paint brush currently uses */
    get paintAssetId() {
        return this.#paintAssetId
    }

    set paintAssetId(assetId: string | undefined) {
        this.#paintAssetId = assetId
    }

    /**
     * Adds a decal on the surface under a viewport point. Placement precision
     * equals pick-proxy/collider precision: the editor raycasts the static
     * proxy boxes, so a curved or skinned receiver yields the box face normal
     * rather than the true surface normal.
     */
    paintDecalAt(clientX: number, clientY: number): Promise<void> {
        if (this.#mode !== 'edit') {
            return Promise.resolve()
        }
        const surface = this.#paintSurface(clientX, clientY)
        if (!surface) {
            this.#updateStatus('decal paint: no surface under the cursor', true)
            return Promise.resolve()
        }
        const json = defaultDecalJson(this.#paintAssetId)
        const local = this.scene.decals.toLocalPlacement(
            surface.gameObject,
            surface.point,
            surface.normal,
            surface.up
        )
        json.position = [
            local.position[0]!,
            local.position[1]!,
            local.position[2]!,
        ]
        json.normal = [local.normal[0]!, local.normal[1]!, local.normal[2]!]
        // the document authors degrees; toLocalPlacement returns radians
        json.roll = (local.roll * 180) / Math.PI
        return this.commands.execute(
            addComponentCommand(this.#createContext(), surface.nodeId, json)
        )
    }

    /**
     * The surface under a viewport point, for decal painting: the node, the
     * world hit point/normal, and the camera's world up as the roll reference.
     * Gizmo markers are never candidates — the GIZMO layer is not raycast.
     */
    #paintSurface(clientX: number, clientY: number) {
        const ray = screenRay(this.scene, this.#canvas, clientX, clientY, {
            origin: vec3.create(),
            direction: vec3.create(),
        })
        if (!ray) {
            return undefined
        }
        // Real colliders first: they return the true surface normal on curved
        // shapes, whereas editor pick proxies are always boxes. The proxy pass
        // covers nodes that have no collider; when both hit, the nearer wins.
        const colliderHit = this.scene.physics.raycast(
            ray.origin,
            ray.direction,
            1000,
            { layers: { ...GAME_PICK_LAYERS } }
        )
        const proxyHit = this.scene.physics.raycast(
            ray.origin,
            ray.direction,
            1000,
            { layers: { ...EDITOR_PICK_LAYERS } }
        )
        const onCollider = colliderHit && this.#paintNodeFor(colliderHit)
        const onProxy = proxyHit && this.#paintNodeFor(proxyHit)
        let chosen = onCollider ?? onProxy
        if (onCollider && onProxy && onCollider.nodeId !== onProxy.nodeId) {
            // Different objects: the nearer one really is in front. For the
            // SAME node the proxy box always encloses the collider, so it is
            // always "nearer" — the collider's true surface normal must win.
            chosen = colliderHit!.toi <= proxyHit!.toi ? onCollider : onProxy
        }
        if (!chosen) {
            return undefined
        }
        // the camera's world up is row 1 of its view matrix (world→camera),
        // which makes a painted decal read upright from the current viewpoint
        const view = this.scene.camera.view
        const up = vec3.create(view[1]!, view[5]!, view[9]!)
        if (vec3.len(up) < 1e-6) {
            vec3.set(0, 1, 0, up)
        }
        return { ...chosen, up }
    }

    /**
     * Maps a physics hit to the document node that should own the decal.
     * Pick proxies resolve straight through the proxy table; a real collider's
     * node is found by walking its scene-tree path (ENGINE entity ids) for the
     * deepest tracked ancestor — a model's collider may sit on an
     * upload-created descendant. Editor-only objects (gizmo markers, the
     * camera rig) are untracked and therefore never receive a decal.
     */
    #paintNodeFor(hit: IRaycastHit) {
        const placement = { point: hit.point, normal: hit.normal }
        const proxyNodeId = this.#proxies.nodeIdFor(hit.gameObject.id)
        if (proxyNodeId) {
            const gameObject =
                this.scene.bindings.gameObjectByNodeId(proxyNodeId)
            return gameObject
                ? { nodeId: proxyNodeId, gameObject, ...placement }
                : undefined
        }
        const path =
            this.scene.objectManager.getObjectPath(hit.gameObject) ?? []
        for (let i = path.length - 1; i >= 0; i--) {
            const nodeId = this.scene.bindings.trackedNodeId(path[i]!)
            if (!nodeId) {
                continue
            }
            const gameObject = this.scene.bindings.gameObjectByNodeId(nodeId)
            if (gameObject) {
                return { nodeId, gameObject, ...placement }
            }
        }
        return undefined
    }

    #updateStatus(message?: string, transient = false) {
        const selectionName =
            this.#selection === SCENE_SELECTION
                ? 'Scene'
                : this.#selection
                  ? (this.scene.bindings.gameObjectByNodeId(this.#selection)
                        ?.name ?? this.#selection)
                  : '—'
        const base =
            this.#statusOverride ??
            `mode: ${this.#mode} · scene: ${
                this.scene.bindings.documentName
            } · nodes: ${
                this.scene.bindings.nodeEntries().length
            } · selection: ${selectionName} · render: ${this.#renderSizeLabel}`
        this.#ui.setStatus(message ?? base)
        this.#syncScenesPanel()
        if (transient) {
            window.setTimeout(() => this.#ui.setStatus(base), 3000)
        }
    }
}
