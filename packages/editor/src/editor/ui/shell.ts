import { type TEditorMode } from '../EditorApp'
import { type TGizmoSpace, type TTransformTool } from '../gizmos/TransformGizmo'
import { icon, type EditorIcon } from './icons'
import { positionMenu } from './menu'
import { PanelLayoutController, type PanelName } from './panels'

export type TRenderPipelineMode = 'deferred' | 'albedo'

/**
 * A render-resolution choice. `scale` multiplies the viewport's CSS size by
 * devicePixelRatio, so the canvas keeps filling the window and the aspect
 * never changes; `absolute` fixes the backing store to an exact pixel size and
 * letterboxes the canvas to match, which is what keeps picking correct (see
 * EditorApp.#applyResolution). `custom` asks the user for a size.
 */
export type TResolutionChoice =
    | { kind: 'scale'; scale: number }
    | { kind: 'absolute'; width: number; height: number }
    | { kind: 'custom' }

export const RESOLUTION_SCALES = [0.25, 0.5, 1, 1.5, 2, 4]
export const RESOLUTION_PRESETS: Array<[number, number]> = [
    [1280, 720],
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
    [7680, 4320],
]

export interface EditorUi {
    setMode: (mode: TEditorMode) => void
    setStatus: (text: string) => void
    setSelection: (label: string | null) => void
    setUndoState: (canUndo: boolean, canRedo: boolean) => void
    setGizmoToggles: (
        lights: boolean,
        colliders: boolean,
        cameras: boolean,
        audio: boolean,
        decals: boolean
    ) => void
    setTool: (tool: TTransformTool) => void
    setGizmoSpace: (space: TGizmoSpace) => void
    setPipelineMode: (mode: TRenderPipelineMode) => void
    /** highlights the toolbar's decal-paint toggle */
    setPaintDecals: (active: boolean) => void
    /**
     * Records the active resolution choice (for the dropdown's checkmarks) and
     * the resulting backing-store size shown in the button's tooltip.
     */
    setResolution: (choice: TResolutionChoice, label: string) => void
}

export interface EditorUiHandlers {
    onMode: (mode: TEditorMode) => void
    onSave: () => void
    onSaveAll: () => void
    onExport: () => void
    onImportModel: () => void
    onImportScript: () => void
    onImportAudio: () => void
    onImportImage: () => void
    onNewScript: () => void
    onUndo: () => void
    onRedo: () => void
    onTool: (tool: TTransformTool) => void
    onToggleLightGizmos: () => void
    onToggleColliderGizmos: () => void
    onToggleCameraGizmos: () => void
    onToggleAudioGizmos: () => void
    onToggleDecalGizmos: () => void
    onToggleGizmoSpace: () => void
    onTogglePipeline: () => void
    onTogglePaintDecals: () => void
    onResolutionChoice: (choice: TResolutionChoice) => void
    onStatus: (message: string) => void
}

interface IDropdownItem {
    label: string
    action: () => void
    disabled?: boolean
    checked?: () => boolean
    keepOpen?: boolean
}

type DropdownEntry = IDropdownItem | 'separator'
function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (text !== undefined) {
        node.textContent = text
    }
    if (className) {
        node.className = className
    }
    return node
}

function mustGet(id: string): HTMLElement {
    const node = document.getElementById(id)
    if (!node) {
        throw new Error(`wheezy editor: #${id} missing from the host page`)
    }
    return node
}

function button(
    label: string,
    title: string,
    disabled = false,
    onClick?: () => void
): HTMLButtonElement {
    const btn = el('button', label, 'ed-btn')
    btn.type = 'button'
    btn.title = title
    btn.setAttribute('aria-label', title)
    btn.disabled = disabled
    if (onClick) {
        btn.addEventListener('click', onClick)
    }
    return btn
}

function iconButton(
    name: EditorIcon,
    title: string,
    onClick: () => void,
    disabled = false
): HTMLButtonElement {
    const btn = button('', title, disabled, onClick)
    btn.classList.add('ed-tool-btn')
    btn.append(icon(name))
    return btn
}

export function buildEditorUi(handlers: EditorUiHandlers): EditorUi {
    const toolbar = mustGet('editor-toolbar')
    const tools = mustGet('editor-tools')
    const inspectorBody = mustGet('editor-inspector-body')
    const status = mustGet('editor-status')
    const layout = new PanelLayoutController({
        panels: {
            hierarchy: mustGet('editor-hierarchy-panel'),
            scenes: mustGet('editor-scenes-panel'),
            assets: mustGet('editor-assets-panel'),
            inspector: mustGet('editor-inspector'),
        },
        onStatus: handlers.onStatus,
    })
    const panelState: Record<PanelName, boolean> = {
        hierarchy: layout.isVisible('hierarchy'),
        scenes: layout.isVisible('scenes'),
        assets: layout.isVisible('assets'),
        inspector: layout.isVisible('inspector'),
    }
    const gizmoState = {
        lights: true,
        colliders: false,
        cameras: true,
        audio: true,
        decals: true,
    }
    let currentResolution: TResolutionChoice = { kind: 'scale', scale: 1 }
    const isScale = (choice: TResolutionChoice, scale: number) =>
        choice.kind === 'scale' && choice.scale === scale
    const isAbsolute = (
        choice: TResolutionChoice,
        width: number,
        height: number
    ) =>
        choice.kind === 'absolute' &&
        choice.width === width &&
        choice.height === height
    const resolutionEntries = (): DropdownEntry[] => [
        ...RESOLUTION_SCALES.map((scale): DropdownEntry => ({
            label: scale === 1 ? 'Native (1×)' : `${scale}× viewport`,
            checked: () => isScale(currentResolution, scale),
            action: () => handlers.onResolutionChoice({ kind: 'scale', scale }),
        })),
        'separator',
        ...RESOLUTION_PRESETS.map(([width, height]): DropdownEntry => ({
            label: `${width}×${height}`,
            checked: () => isAbsolute(currentResolution, width, height),
            action: () =>
                handlers.onResolutionChoice({
                    kind: 'absolute',
                    width,
                    height,
                }),
        })),
        'separator',
        {
            label: 'Custom…',
            action: () => handlers.onResolutionChoice({ kind: 'custom' }),
        },
    ]
    let activeMenu: HTMLElement | undefined
    let activeAnchor: HTMLElement | undefined

    const closeMenu = () => {
        activeMenu?.remove()
        activeMenu = undefined
        activeAnchor = undefined
    }

    const openDropdown = (anchor: HTMLElement, entries: DropdownEntry[]) => {
        closeMenu()
        const menu = el('div', undefined, 'ed-menu')
        const updates: Array<() => void> = []
        for (const entry of entries) {
            if (entry === 'separator') {
                menu.append(el('hr'))
                continue
            }
            const row = el('button')
            row.type = 'button'
            row.disabled = entry.disabled ?? false
            const update = () => {
                row.textContent = `${entry.checked?.() ? '✓' : '\u00a0'} ${entry.label}`
            }
            update()
            updates.push(update)
            row.addEventListener('click', (event) => {
                event.stopPropagation()
                entry.action()
                if (entry.keepOpen) {
                    updates.forEach((refresh) => refresh())
                } else {
                    closeMenu()
                }
            })
            menu.append(row)
        }
        positionMenu(menu, anchor)
        activeMenu = menu
        activeAnchor = anchor
    }

    document.addEventListener('pointerdown', (event) => {
        if (!activeMenu) {
            return
        }
        const target = event.target as Node
        if (activeMenu.contains(target) || activeAnchor?.contains(target)) {
            return
        }
        closeMenu()
    })
    window.addEventListener('resize', closeMenu)

    const togglePanel = (name: PanelName) => {
        panelState[name] = !panelState[name]
        layout.setVisible(name, panelState[name])
    }

    const resetPanels = () => {
        layout.reset()
        for (const name of Object.keys(panelState) as PanelName[]) {
            panelState[name] = true
        }
        handlers.onStatus('Panel layout reset to defaults')
    }

    const brand = el('div', undefined, 'ed-brand')
    const brandMark = el('span', 'w', 'ed-brand-mark')
    brandMark.setAttribute('aria-hidden', 'true')
    const brandCopy = el('span', undefined, 'ed-brand-copy')
    brandCopy.append(
        el('span', 'wheezy', 'ed-brand-name'),
        el('span', 'editor', 'ed-brand-tag')
    )
    brand.append(brandMark, brandCopy)

    const fileButton = button('File', 'File menu')
    fileButton.prepend(icon('file'))
    fileButton.addEventListener('click', () => {
        if (activeAnchor === fileButton) {
            closeMenu()
            return
        }
        openDropdown(fileButton, [
            { label: 'Save', action: handlers.onSave },
            { label: 'Save all', action: handlers.onSaveAll },
            { label: 'Export project', action: handlers.onExport },
            'separator',
            { label: 'Import model…', action: handlers.onImportModel },
            { label: 'Import TS script…', action: handlers.onImportScript },
            { label: 'Import audio…', action: handlers.onImportAudio },
            { label: 'Import image…', action: handlers.onImportImage },
            { label: 'New script…', action: handlers.onNewScript },
        ])
    })

    const viewButton = button('View', 'View and visibility settings')
    viewButton.prepend(icon('view'))
    viewButton.addEventListener('click', () => {
        if (activeAnchor === viewButton) {
            closeMenu()
            return
        }
        const panelItem = (label: string, name: PanelName): IDropdownItem => ({
            label,
            checked: () => panelState[name],
            action: () => togglePanel(name),
            keepOpen: true,
        })
        openDropdown(viewButton, [
            panelItem('Hierarchy', 'hierarchy'),
            panelItem('Scenes', 'scenes'),
            panelItem('Assets', 'assets'),
            panelItem('Inspector', 'inspector'),
            'separator',
            {
                label: 'Light gizmos',
                checked: () => gizmoState.lights,
                action: handlers.onToggleLightGizmos,
                keepOpen: true,
            },
            {
                label: 'Collider gizmos',
                checked: () => gizmoState.colliders,
                action: handlers.onToggleColliderGizmos,
                keepOpen: true,
            },
            {
                label: 'Camera gizmos',
                checked: () => gizmoState.cameras,
                action: handlers.onToggleCameraGizmos,
                keepOpen: true,
            },
            {
                label: 'Audio source gizmos',
                checked: () => gizmoState.audio,
                action: handlers.onToggleAudioGizmos,
                keepOpen: true,
            },
            {
                label: 'Decal gizmos',
                checked: () => gizmoState.decals,
                action: handlers.onToggleDecalGizmos,
                keepOpen: true,
            },
            'separator',
            { label: 'Reset panel layout', action: resetPanels },
        ])
    })

    const playButton = button(
        'Play',
        'Play the scene — Esc returns to the editor'
    )
    playButton.id = 'editor-play'
    playButton.prepend(icon('play'))
    playButton.addEventListener('click', () => handlers.onMode('play'))
    toolbar.append(brand, fileButton, viewButton)

    const toolButtons = new Map<TTransformTool, HTMLButtonElement>()
    const addTool = (name: EditorIcon, title: string, tool: TTransformTool) => {
        const btn = iconButton(name, title, () => handlers.onTool(tool))
        toolButtons.set(tool, btn)
        tools.append(btn)
    }
    addTool('translate', 'Move tool (W)', 'translate')
    addTool('rotate', 'Rotate tool (E)', 'rotate')
    addTool('scale', 'Scale tool (R)', 'scale')
    toolButtons.get('translate')!.dataset['active'] = 'true'

    let gizmoSpace: TGizmoSpace = 'world'
    const spaceButton = iconButton('axes', 'Axes: world', () =>
        handlers.onToggleGizmoSpace()
    )
    const pipelineButton = iconButton(
        'view',
        'Pipeline: albedo',
        handlers.onTogglePipeline
    )
    pipelineButton.dataset['pipelineToggle'] = 'true'
    const decalPaintButton = iconButton(
        'decal',
        'Paint decals: off — turn on, then click a surface to add one',
        handlers.onTogglePaintDecals
    )
    decalPaintButton.dataset['decalPaintToggle'] = 'true'
    const resolutionButton = iconButton(
        'resolution',
        'Render resolution: native',
        () => openDropdown(resolutionButton, resolutionEntries())
    )
    resolutionButton.dataset['resolutionMenu'] = 'true'
    tools.append(
        el('div', undefined, 'ed-sep'),
        spaceButton,
        pipelineButton,
        decalPaintButton,
        resolutionButton,
        el('div', undefined, 'ed-sep')
    )

    const undoButton = iconButton(
        'undo',
        'Undo (Ctrl+Z)',
        () => handlers.onUndo(),
        true
    )
    const redoButton = iconButton(
        'redo',
        'Redo (Ctrl+Y)',
        () => handlers.onRedo(),
        true
    )
    tools.append(
        undoButton,
        redoButton,
        el('div', undefined, 'ed-sep'),
        playButton
    )

    inspectorBody.append(el('div', '(nothing selected)', 'ed-dim'))

    let playing = false
    let undoState: [boolean, boolean] = [false, false]
    const applyUndoState = () => {
        undoButton.disabled = playing || !undoState[0]
        redoButton.disabled = playing || !undoState[1]
    }

    return {
        setMode(mode) {
            playing = mode === 'play'
            document.body.classList.toggle('ed-playing', playing)
            layout.setPlaying(playing)
            fileButton.disabled = playing
            viewButton.disabled = playing
            playButton.disabled = playing
            applyUndoState()
        },
        setStatus(text) {
            status.textContent = text
        },
        setSelection(label) {
            if (label !== null) {
                status.textContent = label
            }
        },
        setUndoState(canUndo, canRedo) {
            undoState = [canUndo, canRedo]
            applyUndoState()
        },
        setGizmoToggles(lights, colliders, cameras, audio, decals) {
            gizmoState.lights = lights
            gizmoState.colliders = colliders
            gizmoState.cameras = cameras
            gizmoState.audio = audio
            gizmoState.decals = decals
        },
        setTool(activeTool) {
            for (const [tool, btn] of toolButtons) {
                btn.dataset['active'] = String(tool === activeTool)
            }
        },
        setGizmoSpace(space) {
            gizmoSpace = space
            spaceButton.title = `Axes: ${gizmoSpace}`
            spaceButton.setAttribute('aria-label', spaceButton.title)
            spaceButton.dataset['active'] = String(space === 'local')
        },
        setPipelineMode(mode) {
            const albedo = mode === 'albedo'
            pipelineButton.title = albedo
                ? 'Pipeline: albedo — click for full lighting'
                : 'Pipeline: full lighting — click for albedo'
            pipelineButton.setAttribute('aria-label', pipelineButton.title)
            pipelineButton.dataset['active'] = String(albedo)
        },
        setPaintDecals(active) {
            decalPaintButton.title = active
                ? 'Paint decals: ON — click a surface to add one (click again to stop)'
                : 'Paint decals: off — turn on, then click a surface to add one'
            decalPaintButton.setAttribute('aria-label', decalPaintButton.title)
            decalPaintButton.dataset['active'] = String(active)
        },
        setResolution(choice, label) {
            currentResolution = choice
            resolutionButton.title = `Render resolution: ${label} — click to change`
            resolutionButton.setAttribute('aria-label', resolutionButton.title)
            // highlight whenever we are off the native viewport size
            resolutionButton.dataset['active'] = String(!isScale(choice, 1))
        },
    }
}
