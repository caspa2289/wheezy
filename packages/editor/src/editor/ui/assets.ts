import { type DocumentBindings } from '../../runtime'
import { icon } from './icons'
import { showContextMenu } from './menu'

export const ASSET_DRAG_MIME = 'application/x-wheezy-asset'

/** every project-asset extension the panel recognizes, for name trimming */
const ASSET_EXTENSION =
    /\.(glb|gltf|ts|wav|mp3|ogg|flac|m4a|aac|png|jpe?g|webp)$/i
/** decal texture files, listed from the same `/__assets` route as models */
const IMAGE_EXTENSION = /\.(png|jpe?g|webp)$/i

export interface IAssetDragData {
    kind: 'model' | 'script' | 'prefab' | 'audio' | 'image'
    assetId?: string
    path: string
}

export interface IAssetsHandlers {
    registerAsset: (
        assetId: string,
        path: string,
        kind: 'glb' | 'script' | 'audio' | 'image'
    ) => void
    openScript: (assetId: string) => void
    onChanged: (message: string) => void
}

interface IAssetEntry extends IAssetDragData {
    registered: boolean
}

interface IAssetFolder {
    folders: Map<string, IAssetFolder>
    assets: IAssetEntry[]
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

function emptyFolder(): IAssetFolder {
    return { folders: new Map(), assets: [] }
}

function assetName(asset: IAssetDragData): string {
    const name = asset.path.split('/').pop() ?? asset.path
    if (asset.kind === 'prefab') {
        return name.replace(/\.wheezy\.prefab\.json$/i, '')
    }
    return name.replace(ASSET_EXTENSION, '')
}

export function readAssetDrag(
    dataTransfer: DataTransfer | null
): IAssetDragData | null {
    if (!dataTransfer) {
        return null
    }
    try {
        const value = JSON.parse(dataTransfer.getData(ASSET_DRAG_MIME)) as
            Partial<IAssetDragData> | undefined
        if (
            value &&
            (value.kind === 'model' ||
                value.kind === 'script' ||
                value.kind === 'prefab' ||
                value.kind === 'audio' ||
                value.kind === 'image') &&
            typeof value.path === 'string'
        ) {
            return {
                kind: value.kind,
                path: value.path,
                assetId:
                    typeof value.assetId === 'string'
                        ? value.assetId
                        : undefined,
            }
        }
    } catch {
        return null
    }
    return null
}

export class AssetsPanel {
    #container: HTMLElement
    #handlers: IAssetsHandlers
    #bindings: DocumentBindings
    #modelFiles: string[] = []
    #scriptFiles: string[] = []
    #prefabFiles: string[] = []
    #collapsedFolders = new Set<string>()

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
        const load = async (route: string): Promise<string[]> => {
            try {
                const response = await fetch(route)
                return response.ok ? ((await response.json()) as string[]) : []
            } catch {
                return []
            }
        }
        ;[this.#modelFiles, this.#scriptFiles, this.#prefabFiles] =
            await Promise.all([
                load('/__assets'),
                load('/__scripts'),
                load('/__prefabs'),
            ])
        this.#render()
    }

    importModel() {
        this.#importFile('.glb,.gltf', 'assets')
    }

    importScript() {
        this.#importFile('.ts', 'scripts')
    }

    importAudio() {
        this.#importFile('.wav,.mp3,.ogg,.flac,.m4a,.aac', 'assets')
    }

    importImage() {
        this.#importFile('.png,.jpg,.jpeg,.webp', 'assets')
    }

    newScript() {
        this.#showScriptDialog()
    }

    #render() {
        this.#container.replaceChildren()
        const tree = el('div', undefined, 'ed-asset-tree')
        for (const [path, folder] of this.#assetTree().folders) {
            this.#renderFolder(tree, folder, path, path, 0)
        }
        if (tree.childElementCount === 0) {
            tree.append(el('div', '(no assets)', 'ed-dim'))
        }
        this.#container.append(tree)
    }

    #assetTree(): IAssetFolder {
        const root = emptyFolder()
        const registered = new Map<string, IAssetEntry>()
        for (const [assetId, asset] of this.#bindings.assets) {
            // clip and cubemap assets have no panel representation of their own
            if (asset.kind === 'clip' || asset.kind === 'cubemap') {
                continue
            }
            registered.set(asset.path, {
                kind: asset.kind === 'glb' ? 'model' : asset.kind,
                assetId,
                path: asset.path,
                registered: true,
            })
        }
        for (const asset of registered.values()) {
            this.#insertAsset(root, asset)
        }
        const addFiles = (
            files: string[],
            directory: string,
            kind: IAssetDragData['kind'],
            extension: RegExp
        ) => {
            for (const file of files) {
                if (!extension.test(file)) {
                    continue
                }
                const path = `${directory}/${file}`
                if (registered.has(path)) {
                    continue
                }
                this.#insertAsset(root, {
                    kind,
                    assetId:
                        kind === 'prefab'
                            ? undefined
                            : file.replace(ASSET_EXTENSION, ''),
                    path,
                    registered: false,
                })
            }
        }
        addFiles(this.#modelFiles, 'assets', 'model', /\.(glb|gltf)$/i)
        addFiles(
            this.#modelFiles,
            'assets',
            'audio',
            /\.(wav|mp3|ogg|flac|m4a|aac)$/i
        )
        addFiles(this.#modelFiles, 'assets', 'image', IMAGE_EXTENSION)
        addFiles(this.#scriptFiles, 'scripts', 'script', /\.ts$/i)
        addFiles(
            this.#prefabFiles,
            'prefabs',
            'prefab',
            /\.wheezy\.prefab\.json$/i
        )
        return root
    }

    #insertAsset(root: IAssetFolder, asset: IAssetEntry) {
        const parts = asset.path.split('/').filter(Boolean)
        let folder = root
        for (const part of parts.slice(0, -1)) {
            let child = folder.folders.get(part)
            if (!child) {
                child = emptyFolder()
                folder.folders.set(part, child)
            }
            folder = child
        }
        folder.assets.push(asset)
    }

    #renderFolder(
        parent: HTMLElement,
        folder: IAssetFolder,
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
        row.title = path
        row.setAttribute('role', 'button')
        row.setAttribute('aria-expanded', String(!collapsed))
        row.tabIndex = 0
        const toggle = () => {
            if (collapsed) {
                this.#collapsedFolders.delete(path)
            } else {
                this.#collapsedFolders.add(path)
            }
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
        if (collapsed) {
            return
        }
        for (const [childName, child] of [...folder.folders].sort(([a], [b]) =>
            a.localeCompare(b)
        )) {
            this.#renderFolder(
                parent,
                child,
                childName,
                `${path}/${childName}`,
                depth + 1
            )
        }
        for (const asset of [...folder.assets].sort((a, b) =>
            assetName(a).localeCompare(assetName(b))
        )) {
            parent.append(this.#assetRow(asset, depth + 1))
        }
    }

    #assetRow(asset: IAssetEntry, depth: number): HTMLElement {
        const row = el('div', undefined, 'ed-row ed-asset-row')
        row.style.paddingLeft = `${20 + depth * 14}px`
        row.draggable = true
        row.dataset['assetKind'] = asset.kind
        row.dataset['assetPath'] = asset.path
        row.append(
            icon(asset.kind),
            el('span', assetName(asset), 'ed-row-name')
        )
        row.title = `${asset.path}\nDrag into the scene or onto an object`
        if (!asset.registered) {
            row.classList.add('ed-asset-unregistered')
        }
        row.addEventListener('dragstart', (event) => {
            if (!event.dataTransfer) {
                return
            }
            const data: IAssetDragData = {
                kind: asset.kind,
                assetId: asset.assetId,
                path: asset.path,
            }
            event.dataTransfer.setData(ASSET_DRAG_MIME, JSON.stringify(data))
            event.dataTransfer.setData('text/plain', asset.path)
            event.dataTransfer.effectAllowed = 'copy'
            row.classList.add('ed-dragging')
        })
        row.addEventListener('dragend', () =>
            row.classList.remove('ed-dragging')
        )
        if (asset.kind === 'script' && asset.assetId) {
            row.addEventListener('contextmenu', (event) => {
                event.preventDefault()
                showContextMenu(
                    [
                        {
                            label: 'Open in IDE',
                            action: () => {
                                if (!asset.registered) {
                                    this.#handlers.registerAsset(
                                        asset.assetId!,
                                        asset.path,
                                        'script'
                                    )
                                }
                                this.#handlers.openScript(asset.assetId!)
                            },
                        },
                    ],
                    event.clientX,
                    event.clientY
                )
            })
        }
        return row
    }

    #showScriptDialog() {
        const previousFocus = document.activeElement as HTMLElement | null
        const backdrop = el('div', undefined, 'ed-modal-backdrop')
        const form = el('form', undefined, 'ed-modal')
        const title = el('div', 'New script', 'ed-modal-title')
        const label = el('label', 'Script name')
        label.htmlFor = 'ed-new-script-name'
        const input = document.createElement('input')
        input.id = 'ed-new-script-name'
        input.name = 'name'
        input.value = 'NewScript'
        input.autocomplete = 'off'
        input.required = true
        const error = el('div', undefined, 'ed-modal-error')
        error.setAttribute('role', 'alert')
        const actions = el('div', undefined, 'ed-modal-actions')
        const cancel = el('button', 'Cancel', 'ed-btn')
        cancel.type = 'button'
        const create = el('button', 'Create', 'ed-btn')
        create.type = 'submit'
        actions.append(cancel, create)
        form.append(title, label, input, error, actions)
        backdrop.append(form)
        document.body.append(backdrop)
        input.focus()
        input.select()

        let submitting = false
        const close = () => {
            if (submitting) {
                return
            }
            backdrop.remove()
            previousFocus?.focus()
        }
        cancel.addEventListener('click', close)
        backdrop.addEventListener('pointerdown', (event) => {
            if (event.target === backdrop) {
                close()
            }
        })
        backdrop.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault()
                close()
            }
        })
        form.addEventListener('submit', (event) => {
            event.preventDefault()
            if (submitting || !input.value.trim()) {
                return
            }
            submitting = true
            input.disabled = true
            cancel.disabled = true
            create.disabled = true
            error.textContent = ''
            void this.#createScript(input.value).then(
                () => {
                    submitting = false
                    backdrop.remove()
                    previousFocus?.focus()
                },
                (reason: unknown) => {
                    submitting = false
                    input.disabled = false
                    cancel.disabled = false
                    create.disabled = false
                    error.textContent = String(reason)
                    input.focus()
                    input.select()
                }
            )
        })
    }

    async #createScript(name: string) {
        try {
            const response = await fetch('/__scripts', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name }),
            })
            if (!response.ok) {
                throw new Error(await response.text())
            }
            const result = (await response.json()) as {
                assetId: string
                path: string
            }
            this.#handlers.registerAsset(result.assetId, result.path, 'script')
            this.#handlers.onChanged(`created ${result.path}`)
        } catch (error) {
            this.#handlers.onChanged(
                `script creation FAILED (${String(error)})`
            )
            throw error
        }
    }

    #importFile(accept: string, directory: 'assets' | 'scripts') {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = accept
        input.addEventListener('change', () => {
            const file = input.files?.[0]
            if (!file) {
                return
            }
            void (async () => {
                try {
                    const response = await fetch(
                        `/project/${directory}/${encodeURIComponent(file.name)}`,
                        { method: 'PUT', body: await file.arrayBuffer() }
                    )
                    if (!response.ok) {
                        throw new Error(`HTTP ${response.status}`)
                    }
                    this.#handlers.onChanged(`imported ${file.name}`)
                    await this.refresh()
                } catch (error) {
                    this.#handlers.onChanged(`import FAILED (${String(error)})`)
                }
            })()
        })
        input.click()
    }
}
