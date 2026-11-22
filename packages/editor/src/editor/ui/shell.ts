import { type TEditorMode } from '../EditorApp'
import { type TTransformTool } from '../gizmos/TransformGizmo'

/**
 * The editor DOM shell (hand-rolled, zero dependencies — the Profiler HUD /
 * AnimationDebugger convention): toolbar (mode buttons, transform tools,
 * gizmo toggles, undo/redo, save/export) plus the status strip. The
 * hierarchy/assets/inspector panels live in their own modules and attach to
 * the containers in `index.html`.
 */

export interface EditorUi {
    setMode: (mode: TEditorMode) => void
    setStatus: (text: string) => void
    setSelection: (label: string | null) => void
    setUndoState: (canUndo: boolean, canRedo: boolean) => void
    setGizmoToggles: (lights: boolean, colliders: boolean) => void
    setTool: (tool: TTransformTool) => void
}

export interface EditorUiHandlers {
    onMode: (mode: TEditorMode) => void
    onSave: () => void
    onExport: () => void
    onUndo: () => void
    onRedo: () => void
    onTool: (tool: TTransformTool) => void
    onToggleLightGizmos: () => void
    onToggleColliderGizmos: () => void
}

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
    disabled: boolean,
    onClick?: () => void
): HTMLButtonElement {
    const btn = el('button', label, 'ed-btn')
    btn.title = title
    btn.disabled = disabled
    if (onClick) {
        btn.addEventListener('click', onClick)
    }
    return btn
}

export function buildEditorUi(handlers: EditorUiHandlers): EditorUi {
    const toolbar = mustGet('editor-toolbar')
    const inspector = mustGet('editor-inspector-body')
    const status = mustGet('editor-status')

    toolbar.append(el('span', 'wheezy editor', 'ed-brand'))

    const modeButtons = new Map<TEditorMode, HTMLButtonElement>()
    const editButton = button('EDIT', 'edit mode', false, () =>
        handlers.onMode('edit')
    )
    editButton.dataset['active'] = 'true'
    modeButtons.set('edit', editButton)
    // PLAY boots a runtime scene from the serialized document; STOP disposes
    // it and returns to the untouched edit scene
    const playButton = button(
        'PLAY',
        'play mode — run the scene as a game',
        false,
        () => handlers.onMode('play')
    )
    modeButtons.set('play', playButton)
    const stopButton = button('STOP', 'stop play mode', true, () =>
        handlers.onMode('edit')
    )
    toolbar.append(editButton, playButton, stopButton)

    toolbar.append(el('div', undefined, 'ed-sep'))
    const toolButtons = new Map<TTransformTool, HTMLButtonElement>()
    const toolButton = (
        label: string,
        title: string,
        toolKind: TTransformTool
    ): HTMLButtonElement => {
        const btn = button(label, title, false, () => handlers.onTool(toolKind))
        toolButtons.set(toolKind, btn)
        return btn
    }
    toolbar.append(
        toolButton('W', 'move tool (W)', 'translate'),
        toolButton('E', 'rotate tool (E)', 'rotate'),
        toolButton('R', 'scale tool (R)', 'scale')
    )
    toolButtons.get('translate')!.dataset['active'] = 'true'

    toolbar.append(el('div', undefined, 'ed-sep'))
    const lightGizmoButton = button('☀ gizmos', 'toggle light gizmos', false)
    lightGizmoButton.dataset['active'] = 'true'
    lightGizmoButton.addEventListener('click', () =>
        handlers.onToggleLightGizmos()
    )
    const colliderGizmoButton = button(
        '▣ gizmos',
        'toggle collider gizmos',
        false
    )
    colliderGizmoButton.dataset['active'] = 'true'
    colliderGizmoButton.addEventListener('click', () =>
        handlers.onToggleColliderGizmos()
    )
    toolbar.append(lightGizmoButton, colliderGizmoButton)

    toolbar.append(el('div', undefined, 'ed-sep'))
    const undoButton = button('↩ Undo', 'undo (Ctrl+Z)', true, () =>
        handlers.onUndo()
    )
    const redoButton = button('↪ Redo', 'redo (Ctrl+Y)', true, () =>
        handlers.onRedo()
    )
    toolbar.append(undoButton, redoButton)

    toolbar.append(el('div', undefined, 'ed-sep'))
    const saveButton = button(
        'Save',
        'save the scene document (Ctrl+S)',
        false,
        () => handlers.onSave()
    )
    // Export compiles the document into a standalone webapp under
    // packages/exports/<name>/ via the dev server's /__export route
    const exportButton = button(
        'Export',
        'compile the scene into a standalone webapp',
        false,
        () => handlers.onExport()
    )
    toolbar.append(saveButton, exportButton)

    inspector.append(el('div', '(nothing selected)', 'ed-dim'))

    // editing is locked while a play session runs
    let playing = false
    let undoState: [boolean, boolean] = [false, false]
    const applyUndoState = () => {
        undoButton.disabled = playing || !undoState[0]
        redoButton.disabled = playing || !undoState[1]
    }

    return {
        setMode(mode) {
            playing = mode === 'play'
            for (const [key, btn] of modeButtons) {
                btn.dataset['active'] = String(key === mode)
            }
            playButton.disabled = playing
            stopButton.disabled = !playing
            saveButton.disabled = playing
            exportButton.disabled = playing
            applyUndoState()
        },
        setStatus(text) {
            status.textContent = text
        },
        setSelection(label) {
            if (label === null) {
                return
            }
            status.textContent = label
        },
        setUndoState(canUndo, canRedo) {
            undoState = [canUndo, canRedo]
            applyUndoState()
        },
        setGizmoToggles(lights, colliders) {
            lightGizmoButton.dataset['active'] = String(lights)
            colliderGizmoButton.dataset['active'] = String(colliders)
        },
        setTool(activeTool) {
            for (const [toolKind, btn] of toolButtons) {
                btn.dataset['active'] = String(toolKind === activeTool)
            }
        },
    }
}
