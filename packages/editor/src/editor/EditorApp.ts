import { engine, Profiler } from '@wheezy/engine'
import { mat4, vec3 } from 'wgpu-matrix'
import {
    applyDocument,
    type DocumentBindings,
    type ISceneDocument,
    loadScene,
    type RuntimeScene,
    serializeNodeTree,
    serializeScene,
    type TComponentJson,
    type TPrimitiveKind,
} from '../runtime'
import { CommandStack } from './commands/CommandStack'
import {
    addComponentCommand,
    createNodeCommand,
    deleteNodeCommand,
    type ICreateNodeSpec,
    type IEditorContext,
    renameNodeCommand,
    reparentNodeCommand,
    setPropertyCommand,
    setTransformCommand,
} from './commands/operations'
import { EditorScene } from './EditorScene'
import { SelectionBox } from './gizmos/SelectionBox'
import {
    TransformGizmo,
    type TGizmoAxis,
    type TTransformTool,
} from './gizmos/TransformGizmo'
import { Picker } from './picking/Picker'
import { computeNodeAabb, PickProxies } from './picking/PickProxies'
import { AssetsPanel } from './ui/assets'
import { HierarchyPanel } from './ui/hierarchy'
import { InspectorPanel } from './ui/inspector'
import { buildEditorUi, type EditorUi } from './ui/shell'

export type TEditorMode = 'edit' | 'play'

/** loaded when no `?scene=` param is given; a 404 leaves the scene empty */
const DEFAULT_SCENE_PATH = 'scenes/default.wheezy.json'
const ASSET_BASE = '/project/'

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
 * Document flow: `?scene=<project-relative path>` (default
 * `scenes/default.wheezy.json`) loads a `*.wheezy.json` into the EditorScene
 * at boot; Save (toolbar / Ctrl+S) serializes the live scene back and PUTs
 * it under `project/scenes/`. The Profiler is play-mode-only here — it is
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
    #statusOverride?: string
    /** the live play-mode scene (undefined outside play) */
    #runtimeScene?: RuntimeScene

    #proxies: PickProxies
    #picker: Picker
    #selectionBox: SelectionBox
    #gizmo: TransformGizmo
    #tool: TTransformTool = 'translate'
    #gizmoDragging = false
    #hierarchy: HierarchyPanel
    #inspector: InspectorPanel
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
            onExport: () => {
                void this.exportScene()
            },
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
        this.#picker = new Picker(this.scene, canvas, this.#proxies, {
            onSelect: (nodeId) => {
                // picking is an edit-mode affordance — during play the
                // viewport shows the runtime scene, not the edit scene; a
                // gizmo drag in progress swallows the click
                if (this.#mode === 'edit' && !this.#gizmoDragging) {
                    this.select(nodeId)
                }
            },
        })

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
                addComponent: (nodeId, json) =>
                    void this.commands.execute(
                        addComponentCommand(context, nodeId, json)
                    ),
            }
        )
        this.#assets = new AssetsPanel(
            document.getElementById('editor-assets')!,
            this.scene.bindings,
            {
                createModel: (assetId) => this.#create('model', assetId),
                registerAsset: (assetId, path) => {
                    if (!this.scene.bindings.assets.has(assetId)) {
                        this.scene.bindings.assets.set(assetId, {
                            kind: 'glb',
                            path,
                        })
                    }
                },
                onImported: () => {
                    this.#updateStatus('asset imported', true)
                },
            }
        )

        this.commands.onChange = () => {
            this.#ui.setUndoState(this.commands.canUndo, this.commands.canRedo)
        }

        window.addEventListener('keydown', (evt) => {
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
                if (this.#selection) {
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
        return this.#runtimeScene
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
            select: (nodeId: string | null) => app.select(nodeId),
            pickAt: (x: number, y: number) => app.pickAtScreen(x, y),
            createNode: (spec: ICreateNodeSpec) => app.createNode(spec),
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
                this.#exitPlay()
            }
        } finally {
            this.#busy = false
        }
    }

    /**
     * PLAY: serialize the edit scene and boot a fresh RuntimeScene from the
     * document — the SAME code path exported apps use, so play-testing
     * validates the export pipeline. The edit scene stays alive and untouched
     * in memory. The profiler is play-mode-only, so it spawns here.
     */
    async #enterPlay() {
        const document = this.serialize()
        const runtime = await loadScene(document, {
            assetBase: ASSET_BASE,
            // share the editor's parsed-GLB cache: entering play re-uploads
            // to the GPU but never re-fetches/re-parses big models
            glbCache: this.scene.bindings.glbCache,
        })
        this.#runtimeScene = runtime
        this.#mode = 'play'
        Profiler.spawn()
        // freeze editor input so flight keys don't bleed into the session
        this.scene.cameraRig.detach()
        this.#gizmo.hide()
        engine.scene = undefined
        engine.scene = runtime
        this.#ui.setMode('play')
        engine.render()
        this.#updateStatus()
    }

    /**
     * STOP: switch back to the untouched edit scene and dispose the runtime
     * scene (objects, GPU data, skinning runs, physics world). Dispose runs
     * AFTER the switch — a scene must not be the active one while disposing.
     */
    #exitPlay() {
        const runtime = this.#runtimeScene
        this.#runtimeScene = undefined
        this.#mode = 'edit'
        Profiler.despawn()
        engine.scene = undefined
        engine.scene = this.scene
        this.scene.cameraRig.attach()
        this.#ui.setMode('edit')
        engine.render()
        runtime?.dispose()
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

    /** writes the serialized document to `project/scenes/<name>.wheezy.json` */
    async save(): Promise<boolean> {
        if (this.#mode !== 'edit') {
            return false
        }
        const document = this.serialize()
        const name = document.meta.name || 'untitled'
        try {
            const response = await fetch(
                `/project/scenes/${encodeURIComponent(name)}.wheezy.json`,
                {
                    method: 'PUT',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(document, null, 2),
                }
            )
            if (!response.ok) {
                this.#updateStatus(
                    `save FAILED (HTTP ${response.status})`,
                    true
                )
                return false
            }
        } catch (error) {
            this.#updateStatus(`save FAILED (${String(error)})`, true)
            return false
        }
        this.#updateStatus(`saved ${name}`, true)
        return true
    }

    /**
     * Compiles the current document into a standalone webapp under
     * `packages/exports/<name>/` via the dev server's `/__export` route
     * (the generator runs server-side; the browser only posts the document).
     */
    async exportScene(): Promise<string | null> {
        if (this.#mode !== 'edit') {
            return null
        }
        const document = this.serialize()
        try {
            const response = await fetch('/__export', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(document),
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

    // ---------- create menu ----------

    #create(kind: string, assetId?: string) {
        const spec: ICreateNodeSpec & { components: TComponentJson[] } = {
            name: this.#uniqueName(kind),
            nodeId: crypto.randomUUID(),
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
                return
            }
            spec.name = this.#uniqueName(assetId)
            spec.matrix = translationMatrix(0, 0, 0)
            spec.components.push({ type: 'model', asset: assetId })
        } else {
            return
        }
        const createdId = spec.nodeId!
        void this.createNode(spec).then(() => this.select(createdId))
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
        const param =
            new URLSearchParams(window.location.search).get('scene') ??
            DEFAULT_SCENE_PATH
        try {
            const response = await fetch(
                `${ASSET_BASE.replace(/\/$/, '')}/${param}`
            )
            if (!response.ok) {
                if (param === DEFAULT_SCENE_PATH) {
                    return // no default scene document — start empty
                }
                throw new Error(`fetch failed (HTTP ${response.status})`)
            }
            const document = (await response.json()) as ISceneDocument
            await applyDocument(this.scene, document, this.scene.bindings, {
                assetBase: ASSET_BASE,
            })
        } catch (error) {
            console.error('wheezy editor: scene load failed', error)
            this.#statusOverride = `scene load FAILED: ${String(error)}`
        }
        this.#loaded = true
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
        if (nodeIds) {
            for (const nodeId of nodeIds) {
                this.#proxies.updateNode(nodeId)
            }
        } else {
            this.#proxies.rebuild()
        }
        this.#hierarchy.refresh(this.scene, this.scene.bindings)
        if (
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
            this.scene.showColliderGizmos
        )
    }

    #isTypingTarget(target: EventTarget | null) {
        const tag = (target as HTMLElement | null)?.tagName
        return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
    }

    #updateStatus(message?: string, transient = false) {
        const selectionName = this.#selection
            ? (this.scene.bindings.gameObjectByNodeId(this.#selection)?.name ??
              this.#selection)
            : '—'
        const base =
            this.#statusOverride ??
            `mode: ${this.#mode} · scene: ${
                this.scene.bindings.documentName
            } · nodes: ${
                this.scene.bindings.nodeEntries().length
            } · selection: ${selectionName}`
        this.#ui.setStatus(message ?? base)
        if (transient) {
            window.setTimeout(() => this.#ui.setStatus(base), 3000)
        }
    }
}
