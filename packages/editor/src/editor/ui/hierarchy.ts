import { type IGameObject, type IScene } from '@wheezy/engine'
import { type DocumentBindings } from '../../runtime'
import { ASSET_DRAG_MIME, readAssetDrag, type IAssetDragData } from './assets'
import { showContextMenu } from './menu'

export interface IHierarchyHandlers {
    selected: () => string | null
    select: (nodeId: string | null) => void
    rename: (nodeId: string, name: string) => void
    remove: (nodeId: string) => void
    reparent: (nodeId: string, newParentId: string | null) => void
    savePrefab: (nodeId: string) => void
    dropAsset: (asset: IAssetDragData, targetNodeId: string | null) => void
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

export const SCENE_SELECTION = '__scene__'

export class HierarchyPanel {
    #container: HTMLElement
    #handlers: IHierarchyHandlers
    #scene?: IScene
    #bindings?: DocumentBindings
    #rows = new Map<string, HTMLElement>()
    #openMenu?: HTMLElement
    #menuAnchor?: HTMLElement
    #dragNodeId: string | null = null
    #collapsedNodes = new Set<string>()

    constructor(container: HTMLElement, handlers: IHierarchyHandlers) {
        this.#container = container
        this.#handlers = handlers
        container.addEventListener('dragover', (event) => {
            if (
                this.#dragNodeId ||
                event.dataTransfer?.types.includes(ASSET_DRAG_MIME)
            ) {
                event.preventDefault()
            }
        })
        container.addEventListener('drop', (event) => {
            const asset = readAssetDrag(event.dataTransfer)
            if (asset) {
                event.preventDefault()
                this.#handlers.dropAsset(asset, null)
                return
            }
            event.preventDefault()
            const dragged = this.#dragNodeId
            this.#dragNodeId = null
            if (dragged && event.target === container) {
                handlers.reparent(dragged, null)
            }
        })
        document.addEventListener('pointerdown', (event) => {
            if (!this.#openMenu) {
                return
            }
            const target = event.target as Node
            if (
                this.#openMenu.contains(target) ||
                this.#menuAnchor?.contains(target)
            ) {
                return
            }
            this.#closeMenu()
        })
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
        create.title = 'Create a node'
        create.addEventListener('click', (event) => {
            event.stopPropagation()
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
        this.#menuAnchor = anchor
        const menu = el('div', undefined, 'ed-menu')
        const item = (label: string, kind: string, assetId?: string) => {
            const button = el('button', label)
            button.addEventListener('click', (event) => {
                event.stopPropagation()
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
        item('Audio Source', 'audioSource')
        item('Physics Ground', 'ground')
        const models = this.#handlers.modelAssets()
        if (models.length > 0) {
            menu.append(el('hr'))
            for (const asset of models) {
                item(`Model: ${asset.id}`, 'model', asset.id)
            }
        }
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
        this.#menuAnchor = undefined
    }

    #buildTree(): HTMLElement {
        const tree = el('div', undefined, 'ed-tree')
        this.#rows.clear()
        const scene = this.#scene
        const bindings = this.#bindings
        const rootPath = scene
            ? scene.objectManager.getObjectPath(scene.root)
            : undefined
        const rootContent =
            scene && rootPath
                ? scene.objectManager.sceneTree.getNodeContentAt(rootPath)
                : null
        const hasChildren = Boolean(rootContent?.children?.size)
        const sceneRow = this.#buildSceneRow(hasChildren)
        tree.append(sceneRow)
        this.#rows.set(SCENE_SELECTION, sceneRow)
        if (!scene || !bindings || !rootContent?.children?.size) {
            tree.append(el('div', '(empty scene)', 'ed-dim'))
            return tree
        }
        if (this.#collapsedNodes.has(SCENE_SELECTION)) {
            return tree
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
                const children = [
                    ...(childContent.children?.values() ?? []),
                ] as Array<{
                    gameObject: IGameObject
                }>
                const hasChildren = children.some((child) =>
                    bindings.isTracked(child.gameObject.id)
                )
                const row = this.#buildRow(
                    nodeId,
                    gameObject,
                    depth,
                    hasChildren
                )
                tree.append(row)
                this.#rows.set(nodeId, row)
                if (!this.#collapsedNodes.has(nodeId)) {
                    walk(childContent, depth + 1)
                }
            })
        }
        walk(rootContent, 1)
        return tree
    }

    #disclosure(id: string, hasChildren: boolean): HTMLElement {
        if (!hasChildren) {
            return el('span', undefined, 'ed-tree-toggle ed-tree-spacer')
        }
        const collapsed = this.#collapsedNodes.has(id)
        const toggle = el('button', collapsed ? '▸' : '▾', 'ed-tree-toggle')
        toggle.type = 'button'
        toggle.title = collapsed ? 'Expand' : 'Collapse'
        toggle.setAttribute('aria-label', toggle.title)
        toggle.setAttribute('aria-expanded', String(!collapsed))
        toggle.addEventListener('click', (event) => {
            event.stopPropagation()
            if (collapsed) {
                this.#collapsedNodes.delete(id)
            } else {
                this.#collapsedNodes.add(id)
            }
            this.refresh(this.#scene!, this.#bindings!)
        })
        return toggle
    }

    #buildSceneRow(hasChildren: boolean): HTMLElement {
        const row = el('div', undefined, 'ed-row')
        row.style.paddingLeft = '6px'
        row.dataset['nodeId'] = SCENE_SELECTION
        row.append(
            this.#disclosure(SCENE_SELECTION, hasChildren),
            el('span', 'Scene', 'ed-row-name')
        )
        row.addEventListener('click', () =>
            this.#handlers.select(SCENE_SELECTION)
        )
        row.addEventListener('dragover', (event) => {
            if (
                this.#dragNodeId ||
                event.dataTransfer?.types.includes(ASSET_DRAG_MIME)
            ) {
                event.preventDefault()
                event.stopPropagation()
                row.classList.add('ed-dragover')
            }
        })
        row.addEventListener('dragleave', () => {
            row.classList.remove('ed-dragover')
        })
        row.addEventListener('drop', (event) => {
            event.preventDefault()
            event.stopPropagation()
            row.classList.remove('ed-dragover')
            const asset = readAssetDrag(event.dataTransfer)
            if (asset) {
                this.#handlers.dropAsset(asset, null)
                return
            }
            const dragged =
                this.#dragNodeId || event.dataTransfer?.getData(DRAG_MIME)
            this.#dragNodeId = null
            if (dragged && dragged !== SCENE_SELECTION) {
                this.#handlers.reparent(dragged, null)
            }
        })
        return row
    }

    #buildRow(
        nodeId: string,
        gameObject: IGameObject,
        depth: number,
        hasChildren: boolean
    ): HTMLElement {
        const name = gameObject.name
        const row = el('div', undefined, 'ed-row')
        row.style.paddingLeft = `${6 + depth * 12}px`
        row.dataset['nodeId'] = nodeId
        row.draggable = true

        const label = el('span', name, 'ed-row-name')
        row.append(this.#disclosure(nodeId, hasChildren), label)

        const remove = el('button', '✕', 'ed-icon-btn')
        remove.title = 'Delete node'
        remove.addEventListener('click', (event) => {
            event.stopPropagation()
            this.#handlers.remove(nodeId)
        })
        row.append(remove)

        row.addEventListener('click', () => this.#handlers.select(nodeId))
        row.addEventListener('dblclick', (event) => {
            event.stopPropagation()
            this.#beginRename(label, nodeId, name)
        })
        row.addEventListener('contextmenu', (event) => {
            event.preventDefault()
            this.#handlers.select(nodeId)
            showContextMenu(
                [
                    {
                        label: 'Rename',
                        action: () => this.#beginRename(label, nodeId, name),
                    },
                    {
                        label: 'Unparent',
                        disabled: !this.#hasDocumentParent(gameObject),
                        action: () => this.#handlers.reparent(nodeId, null),
                    },
                    {
                        label: 'Save as prefab',
                        action: () => this.#handlers.savePrefab(nodeId),
                    },
                    'separator',
                    {
                        label: 'Delete',
                        danger: true,
                        action: () => this.#handlers.remove(nodeId),
                    },
                ],
                event.clientX,
                event.clientY
            )
        })

        row.addEventListener('dragstart', (event) => {
            this.#dragNodeId = nodeId
            event.dataTransfer?.setData(DRAG_MIME, nodeId)
            if (event.dataTransfer) {
                event.dataTransfer.effectAllowed = 'move'
            }
        })
        row.addEventListener('dragend', () => {
            this.#dragNodeId = null
        })
        row.addEventListener('dragover', (event) => {
            const assetDrag =
                event.dataTransfer?.types.includes(ASSET_DRAG_MIME)
            if (
                (this.#dragNodeId && this.#dragNodeId !== nodeId) ||
                assetDrag
            ) {
                event.preventDefault()
                event.stopPropagation()
                row.classList.add('ed-dragover')
            }
        })
        row.addEventListener('dragleave', () => {
            row.classList.remove('ed-dragover')
        })
        row.addEventListener('drop', (event) => {
            event.preventDefault()
            event.stopPropagation()
            row.classList.remove('ed-dragover')
            const asset = readAssetDrag(event.dataTransfer)
            if (asset) {
                this.#handlers.dropAsset(asset, nodeId)
                return
            }
            const dragged =
                this.#dragNodeId || event.dataTransfer?.getData(DRAG_MIME)
            this.#dragNodeId = null
            if (dragged && dragged !== nodeId) {
                this.#handlers.reparent(dragged, nodeId)
            }
        })
        return row
    }

    #hasDocumentParent(gameObject: IGameObject): boolean {
        const scene = this.#scene
        const bindings = this.#bindings
        if (!scene || !bindings) {
            return false
        }
        const path = scene.objectManager.getObjectPath(gameObject)
        if (!path || path.length < 2) {
            return false
        }
        const parent = scene.objectManager.sceneTree.getNodeContentAt(
            path.slice(0, -1)
        )
        return Boolean(
            parent &&
            parent.gameObject !== scene.root &&
            bindings.isTracked(parent.gameObject.id)
        )
    }

    #beginRename(label: HTMLElement, nodeId: string, currentName: string) {
        const input = document.createElement('input')
        input.type = 'text'
        input.value = currentName
        input.className = 'ed-rename-input'
        label.replaceWith(input)
        input.focus()
        input.select()
        let finished = false
        const commit = () => {
            if (finished) {
                return
            }
            finished = true
            const next = input.value.trim()
            if (next && next !== currentName) {
                this.#handlers.rename(nodeId, next)
            } else {
                this.refresh(this.#scene!, this.#bindings!)
            }
        }
        input.addEventListener('keydown', (event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
                commit()
            } else if (event.key === 'Escape') {
                finished = true
                this.refresh(this.#scene!, this.#bindings!)
            }
        })
        input.addEventListener('blur', commit)
    }
}
