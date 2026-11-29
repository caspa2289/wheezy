import type { IProjectSceneJson } from '../../runtime'
import { icon } from './icons'
import { showContextMenu } from './menu'

export interface ISceneViewEntry extends IProjectSceneJson {
    active: boolean
    startup: boolean
    dirty: boolean
}

export interface IScenesPanelHandlers {
    open: (sceneId: string) => void
    create: () => void
    playProject: () => void
    duplicate: (sceneId: string) => void
    delete: (sceneId: string) => void
    setStartup: (sceneId: string) => void
}

interface SceneFolder {
    folders: Map<string, SceneFolder>
    scenes: ISceneViewEntry[]
}

const emptyFolder = (): SceneFolder => ({
    folders: new Map(),
    scenes: [],
})

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (text !== undefined) node.textContent = text
    if (className) node.className = className
    return node
}

export class ScenesPanel {
    #container: HTMLElement
    #handlers: IScenesPanelHandlers
    #entries: ISceneViewEntry[] = []
    #collapsedFolders = new Set<string>()

    constructor(container: HTMLElement, handlers: IScenesPanelHandlers) {
        this.#container = container
        this.#handlers = handlers
    }

    refresh(entries: ISceneViewEntry[]) {
        this.#entries = entries.map((entry) => ({ ...entry }))
        this.#render()
    }

    #render() {
        this.#container.replaceChildren()
        const actions = el('div', undefined, 'ed-scene-actions')
        const create = el('button', 'New scene', 'ed-btn')
        create.type = 'button'
        create.dataset.sceneAction = 'new'
        create.addEventListener('click', () => this.#handlers.create())
        const play = el('button', 'Play startup', 'ed-btn')
        play.type = 'button'
        play.dataset.sceneAction = 'play-startup'
        play.addEventListener('click', () => this.#handlers.playProject())
        actions.append(create, play)
        const tree = el('div', undefined, 'ed-asset-tree ed-scene-tree')
        const root = emptyFolder()
        for (const entry of this.#entries) this.#insert(root, entry)
        this.#renderChildren(tree, root, '', 0)
        if (this.#entries.length === 0) {
            tree.append(el('div', '(no scenes)', 'ed-dim'))
        }
        this.#container.append(actions, tree)
    }

    #insert(root: SceneFolder, entry: ISceneViewEntry) {
        const parts = entry.path.split('/').filter(Boolean)
        const folders = parts.slice(0, -1)
        if (folders[0] === 'scenes') folders.shift()
        let folder = root
        for (const part of folders) {
            let child = folder.folders.get(part)
            if (!child) {
                child = emptyFolder()
                folder.folders.set(part, child)
            }
            folder = child
        }
        folder.scenes.push(entry)
    }

    #renderChildren(
        parent: HTMLElement,
        folder: SceneFolder,
        path: string,
        depth: number
    ) {
        for (const [name, child] of [...folder.folders].sort(([a], [b]) =>
            a.localeCompare(b)
        )) {
            const childPath = path ? `${path}/${name}` : name
            this.#renderFolder(parent, child, name, childPath, depth)
        }
        for (const scene of [...folder.scenes].sort((a, b) =>
            a.name.localeCompare(b.name)
        )) {
            parent.append(this.#sceneRow(scene, depth))
        }
    }

    #renderFolder(
        parent: HTMLElement,
        folder: SceneFolder,
        name: string,
        path: string,
        depth: number
    ) {
        const collapsed = this.#collapsedFolders.has(path)
        const row = el('div', undefined, 'ed-row ed-asset-folder')
        row.style.paddingLeft = `${4 + depth * 14}px`
        row.append(
            el('span', collapsed ? '▸' : '▾', 'ed-folder-chevron'),
            icon(collapsed ? 'folder' : 'folder-open'),
            el('span', name, 'ed-row-name')
        )
        row.title = `scenes/${path}`
        row.tabIndex = 0
        row.setAttribute('role', 'button')
        row.setAttribute('aria-expanded', String(!collapsed))
        const toggle = () => {
            if (collapsed) this.#collapsedFolders.add(path)
            else this.#collapsedFolders.delete(path)
            this.#render()
        }
        row.addEventListener('click', toggle)
        row.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                toggle()
            }
        })
        parent.append(row)
        if (!collapsed) {
            this.#renderChildren(parent, folder, path, depth + 1)
        }
    }

    #sceneRow(entry: ISceneViewEntry, depth: number) {
        const row = el('div', undefined, 'ed-row ed-scene-row')
        row.style.paddingLeft = `${20 + depth * 14}px`
        row.dataset.sceneId = entry.id
        row.dataset.scenePath = entry.path
        row.tabIndex = 0
        row.setAttribute('role', 'button')
        if (entry.active) {
            row.classList.add('ed-selected')
            row.setAttribute('aria-current', 'true')
        }
        const name = el('span', entry.name, 'ed-row-name')
        row.append(icon('file'), name)
        if (entry.dirty) {
            const dirty = el('span', '•', 'ed-scene-dirty')
            dirty.title = 'Unsaved changes'
            row.append(dirty)
        }
        if (entry.startup) {
            const startup = el('span', '★', 'ed-scene-startup')
            startup.title = 'Startup scene'
            startup.setAttribute('aria-label', 'Startup scene')
            row.append(startup)
        }
        row.title = `${entry.path}${entry.active ? '\nActive scene' : ''}`
        const open = () => this.#handlers.open(entry.id)
        row.addEventListener('click', open)
        row.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                open()
            }
        })
        row.addEventListener('contextmenu', (event) => {
            event.preventDefault()
            showContextMenu(
                [
                    { label: 'Open scene', action: open },
                    {
                        label: 'Set as startup',
                        action: () => this.#handlers.setStartup(entry.id),
                        disabled: entry.startup,
                    },
                    'separator',
                    {
                        label: 'Duplicate…',
                        action: () => this.#handlers.duplicate(entry.id),
                    },
                    {
                        label: 'Delete…',
                        action: () => this.#handlers.delete(entry.id),
                        disabled: this.#entries.length <= 1,
                        danger: true,
                    },
                ],
                event.clientX,
                event.clientY
            )
        })
        return row
    }
}
