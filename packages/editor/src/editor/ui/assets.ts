import { type DocumentBindings } from '../../runtime'

/**
 * Assets panel: lists the project's asset files (from the dev server's
 * `/__assets` route) plus the document's registered assets. Clicking a GLB
 * creates a model node from it (registering the asset when needed);
 * "Import…" uploads a file into `project/assets/` via the dev server's PUT
 * route and registers it.
 */

export interface IAssetsHandlers {
    createModel: (assetId: string) => void
    registerAsset: (assetId: string, path: string) => void
    onImported: () => void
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

export class AssetsPanel {
    #container: HTMLElement
    #handlers: IAssetsHandlers
    #bindings: DocumentBindings
    #projectFiles: string[] = []

    constructor(
        container: HTMLElement,
        bindings: DocumentBindings,
        handlers: IAssetsHandlers
    ) {
        this.#container = container
        this.#bindings = bindings
        this.#handlers = handlers
    }

    async refresh() {
        try {
            const response = await fetch('/__assets')
            this.#projectFiles = response.ok
                ? ((await response.json()) as string[])
                : []
        } catch {
            this.#projectFiles = []
        }
        this.#render()
    }

    #render() {
        this.#container.replaceChildren()

        const importButton = el('button', 'Import GLB…', 'ed-btn')
        importButton.addEventListener('click', () => this.#importFile())
        this.#container.append(importButton)

        // registered document assets first, then unregistered project files
        const registered = new Set<string>()
        for (const [assetId, asset] of this.#bindings.assets) {
            if (asset.kind !== 'glb') {
                continue
            }
            registered.add(asset.path)
            this.#container.append(this.#assetRow(assetId, asset.path))
        }
        for (const file of this.#projectFiles) {
            const path = `assets/${file}`
            if (!path.toLowerCase().endsWith('.glb') || registered.has(path)) {
                continue
            }
            const assetId = file.replace(/\.glb$/i, '')
            this.#container.append(this.#assetRow(assetId, path, true))
        }
        if (this.#container.childElementCount === 1) {
            this.#container.append(el('div', '(no assets)', 'ed-dim'))
        }
    }

    #assetRow(assetId: string, path: string, unregistered = false) {
        const row = el('div', undefined, 'ed-row ed-asset-row')
        row.append(
            el(
                'span',
                unregistered ? `${assetId} (project)` : assetId,
                'ed-row-name'
            )
        )
        const add = el('button', '+', 'ed-icon-btn')
        add.title = `create a model node from ${path}`
        add.addEventListener('click', (evt) => {
            evt.stopPropagation()
            if (unregistered) {
                this.#handlers.registerAsset(assetId, path)
            }
            this.#handlers.createModel(assetId)
        })
        row.append(add)
        row.addEventListener('dblclick', () => {
            if (unregistered) {
                this.#handlers.registerAsset(assetId, path)
            }
            this.#handlers.createModel(assetId)
        })
        return row
    }

    #importFile() {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = '.glb,.gltf'
        input.addEventListener('change', () => {
            const file = input.files?.[0]
            if (!file) {
                return
            }
            void (async () => {
                const response = await fetch(
                    `/project/assets/${encodeURIComponent(file.name)}`,
                    { method: 'PUT', body: await file.arrayBuffer() }
                )
                if (response.ok) {
                    this.#handlers.onImported()
                    await this.refresh()
                }
            })()
        })
        input.click()
    }
}
