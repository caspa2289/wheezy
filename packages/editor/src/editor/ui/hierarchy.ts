import { type IGameObject, type IScene } from '@wheezy/engine'
import { type DocumentBindings } from '../../runtime'

/**
 * Hierarchy panel: the document node tree (DFS order matching the
 * serializer). Click selects, double-click renames inline, rows are HTML5
 * drag sources/targets for reparenting (dropping on the panel background
 * reparents to the scene root), ✕ deletes, and "+ Create" opens the node
 * creation menu (empties, primitives, lights, camera, physics ground,
 * models from the asset registry).
 */

export interface IHierarchyHandlers {
    selected: () => string | null
    select: (nodeId: string | null) => void
    rename: (nodeId: string, name: string) => void
    remove: (nodeId: string) => void
    reparent: (nodeId: string, newParentId: string | null) => void
    create: (kind: string, assetId?: string) => void
    modelAssets: () => Array<{ id: string; path: string }>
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

const DRAG_MIME = 'text/wheezy-node'

export class HierarchyPanel {
    #container: HTMLElement
    #handlers: IHierarchyHandlers
    #scene?: IScene
    #bindings?: DocumentBindings
    #rows = new Map<string, HTMLElement>()
    #openMenu?: HTMLElement
    #dragNodeId: string | null = null

    constructor(container: HTMLElement, handlers: IHierarchyHandlers) {
        this.#container = container
        this.#handlers = handlers
        // dropping on the panel background reparents to the scene root
        container.addEventListener('dragover', (evt) => {
            if (this.#dragNodeId) {
                evt.preventDefault()
            }
        })
        container.addEventListener('drop', (evt) => {
            evt.preventDefault()
            const dragged = this.#dragNodeId
            this.#dragNodeId = null
            if (dragged && evt.target === container) {
                handlers.reparent(dragged, null)
            }
        })
        document.addEventListener('pointerdown', () => this.#closeMenu())
    }

    refresh(scene: IScene, bindings: DocumentBindings) {
        this.#scene = scene
        this.#bindings = bindings
        this.#closeMenu()
        this.#container.replaceChildren(this.#buildHeader(), this.#buildTree())
        this.setSelected(this.#handlers.selected())
    }

    setSelected(nodeId: string | null) {
        for (const [id, row] of this.#rows) {
            row.classList.toggle('ed-selected', id === nodeId)
        }
    }

    #buildHeader(): HTMLElement {
        const header = el('div', undefined, 'ed-hierarchy-header')
        const create = el('button', '+ Create', 'ed-btn')
        create.title = 'create a node'
        create.addEventListener('click', (evt) => {
            evt.stopPropagation()
            this.#toggleCreateMenu(create)
        })
        header.append(create)
        return header
    }

    #toggleCreateMenu(anchor: HTMLElement) {
        if (this.#openMenu) {
            this.#closeMenu()
            return
        }
        const menu = el('div', undefined, 'ed-menu')
        const item = (label: string, kind: string, assetId?: string) => {
            const button = el('button', label)
            button.addEventListener('click', (evt) => {
                evt.stopPropagation()
                this.#closeMenu()
                this.#handlers.create(kind, assetId)
            })
            menu.append(button)
        }
        item('Empty Node', 'empty')
        item('Cube', 'primitive:cube')
        item('Sphere', 'primitive:sphere')
        item('Plane', 'primitive:plane')
        item('Capsule', 'primitive:capsule')
        menu.append(el('hr'))
        item('Directional Light', 'light:directional')
        item('Point Light', 'light:point')
        item('Spot Light', 'light:spot')
        menu.append(el('hr'))
        item('Camera', 'camera')
        item('Physics Ground', 'ground')
        const models = this.#handlers.modelAssets()
        if (models.length > 0) {
            menu.append(el('hr'))
            for (const asset of models) {
                item(`Model: ${asset.id}`, 'model', asset.id)
            }
        }
        // position under the anchor
        const rect = anchor.getBoundingClientRect()
        menu.style.position = 'fixed'
        menu.style.left = `${rect.left}px`
        menu.style.top = `${rect.bottom + 2}px`
        document.body.append(menu)
        this.#openMenu = menu
    }

    #closeMenu() {
        this.#openMenu?.remove()
        this.#openMenu = undefined
    }

    #buildTree(): HTMLElement {
        const tree = el('div', undefined, 'ed-tree')
        this.#rows.clear()
        const scene = this.#scene
        const bindings = this.#bindings
        if (!scene || !bindings) {
            tree.append(el('div', '(empty scene)', 'ed-dim'))
            return tree
        }
        const rootPath = scene.objectManager.getObjectPath(scene.root)
        const rootContent = rootPath
            ? scene.objectManager.sceneTree.getNodeContentAt(rootPath)
            : null
        if (!rootContent?.children || rootContent.children.size === 0) {
            tree.append(el('div', '(empty scene)', 'ed-dim'))
        }
        const walk = (
            content: {
                gameObject: IGameObject
                children: Map<string, any> | null
            },
            depth: number
        ) => {
            content.children?.forEach((childContent) => {
                const gameObject = childContent.gameObject as IGameObject
                if (!bindings.isTracked(gameObject.id)) {
                    return
                }
                const nodeId = bindings.nodeId(gameObject)
                const row = this.#buildRow(nodeId, gameObject.name, depth)
                tree.append(row)
                this.#rows.set(nodeId, row)
                walk(childContent, depth + 1)
            })
        }
        walk(rootContent!, 0)
        return tree
    }

    #buildRow(nodeId: string, name: string, depth: number): HTMLElement {
        const row = el('div', undefined, 'ed-row')
        row.style.paddingLeft = `${6 + depth * 12}px`
        row.dataset['nodeId'] = nodeId
        row.draggable = true

        const label = el('span', name, 'ed-row-name')
        row.append(label)

        const remove = el('button', '✕', 'ed-icon-btn')
        remove.title = 'delete node'
        remove.addEventListener('click', (evt) => {
            evt.stopPropagation()
            this.#handlers.remove(nodeId)
        })
        row.append(remove)

        row.addEventListener('click', () => this.#handlers.select(nodeId))
        row.addEventListener('dblclick', (evt) => {
            evt.stopPropagation()
            this.#beginRename(row, label, nodeId, name)
        })

        row.addEventListener('dragstart', (evt) => {
            this.#dragNodeId = nodeId
            evt.dataTransfer?.setData(DRAG_MIME, nodeId)
            if (evt.dataTransfer) {
                evt.dataTransfer.effectAllowed = 'move'
            }
        })
        row.addEventListener('dragend', () => {
            this.#dragNodeId = null
        })
        row.addEventListener('dragover', (evt) => {
            if (this.#dragNodeId && this.#dragNodeId !== nodeId) {
                evt.preventDefault()
                evt.stopPropagation()
                row.classList.add('ed-dragover')
            }
        })
        row.addEventListener('dragleave', () => {
            row.classList.remove('ed-dragover')
        })
        row.addEventListener('drop', (evt) => {
            evt.preventDefault()
            evt.stopPropagation()
            row.classList.remove('ed-dragover')
            const dragged =
                this.#dragNodeId || evt.dataTransfer?.getData(DRAG_MIME)
            this.#dragNodeId = null
            if (dragged && dragged !== nodeId) {
                this.#handlers.reparent(dragged, nodeId)
            }
        })
        return row
    }

    #beginRename(
        row: HTMLElement,
        label: HTMLElement,
        nodeId: string,
        currentName: string
    ) {
        const input = document.createElement('input')
        input.type = 'text'
        input.value = currentName
        input.className = 'ed-rename-input'
        label.replaceWith(input)
        input.focus()
        input.select()
        const commit = () => {
            const next = input.value.trim()
            if (next && next !== currentName) {
                this.#handlers.rename(nodeId, next)
            } else {
                this.refresh(this.#scene!, this.#bindings!)
            }
        }
        input.addEventListener('keydown', (evt) => {
            evt.stopPropagation()
            if (evt.key === 'Enter') {
                commit()
            } else if (evt.key === 'Escape') {
                this.refresh(this.#scene!, this.#bindings!)
            }
        })
        input.addEventListener('blur', commit)
        void row
    }
}
