export type PanelName = 'hierarchy' | 'scenes' | 'assets' | 'inspector'

interface PanelLayoutEntry {
    left: number
    top: number
    width: number
    height: number
    z: number
    visible: boolean
    detached: boolean
}

type PanelLayout = Record<PanelName, PanelLayoutEntry>

interface PanelLayoutOptions {
    panels: Record<PanelName, HTMLElement>
    onStatus: (message: string) => void
}

const STORAGE_KEY = 'wheezy-editor-layout-v2'
const PANEL_NAMES: PanelName[] = ['hierarchy', 'scenes', 'assets', 'inspector']

export class PanelLayoutController {
    #document: Document
    #window: Window
    #panels: Record<PanelName, HTMLElement>
    #onStatus: (message: string) => void
    #layout: PanelLayout
    #popups = new Map<PanelName, Window>()
    #hosts = new Map<PanelName, Comment>()
    #resizeTimer?: number
    #nextZ = 20
    #playing = false
    #disposing = false

    constructor(options: PanelLayoutOptions) {
        this.#document = options.panels.hierarchy.ownerDocument
        this.#window = this.#document.defaultView!
        this.#panels = options.panels
        this.#onStatus = options.onStatus
        this.#layout = this.#load()

        const restore: PanelName[] = []
        for (const name of PANEL_NAMES) {
            const panel = this.#panels[name]
            const entry = this.#layout[name]
            panel.classList.add('ed-document-panel')
            panel.hidden = !entry.visible
            this.#apply(name)
            this.#nextZ = Math.max(this.#nextZ, entry.z + 1)
            if (entry.detached) {
                restore.push(name)
            }
            panel.addEventListener('pointerdown', () => this.#raise(name))
            panel
                .querySelector<HTMLElement>('[data-detach-panel]')
                ?.addEventListener('click', (event) => {
                    event.stopPropagation()
                    if (this.#popups.has(name)) {
                        this.attach(name)
                    } else {
                        this.detach(name)
                    }
                })
            this.#makeDraggable(name)
            const observer = new ResizeObserver(() => {
                if (
                    this.#popups.has(name) ||
                    panel.hidden ||
                    panel.clientWidth <= 0 ||
                    panel.clientHeight <= 0
                ) {
                    return
                }
                entry.width = panel.offsetWidth
                entry.height = panel.offsetHeight
                this.#window.clearTimeout(this.#resizeTimer)
                this.#resizeTimer = this.#window.setTimeout(
                    () => this.#save(),
                    150
                )
            })
            observer.observe(panel)
        }

        if (restore.length > 0) {
            this.#window.addEventListener(
                'pointerdown',
                () => {
                    for (const name of restore) {
                        this.detach(name)
                    }
                },
                { once: true }
            )
        }
        this.#window.addEventListener('beforeunload', () => {
            this.#save()
            this.#disposing = true
            for (const popup of this.#popups.values()) {
                popup.close()
            }
        })
    }

    isVisible(name: PanelName) {
        return this.#layout[name].visible
    }

    setVisible(name: PanelName, visible: boolean) {
        if (visible && !this.#layout[name].visible) {
            this.#layout[name].visible = true
            this.#panels[name].hidden = false
        } else if (!visible) {
            this.attach(name)
            this.#layout[name].visible = false
            this.#panels[name].hidden = true
        }
        this.#save()
    }

    setPlaying(playing: boolean) {
        this.#playing = playing
        for (const popup of this.#popups.values()) {
            popup.document.body.classList.toggle('ed-playing', playing)
        }
    }

    detach(name: PanelName) {
        const existing = this.#popups.get(name)
        if (existing && !existing.closed) {
            existing.focus()
            return
        }
        if (!this.#layout[name].visible || this.#popups.has(name)) {
            return
        }
        const panel = this.#panels[name]
        const entry = this.#layout[name]
        const popup = this.#window.open(
            '',
            `wheezy-editor-${name}`,
            `popup=yes,width=${Math.round(entry.width)},height=${Math.round(entry.height)}`
        )
        if (!popup) {
            this.#onStatus(
                `Allow popups to detach the ${name} panel into a separate window`
            )
            return
        }

        popup.document.title = `Wheezy ${name}`
        popup.document.head.replaceChildren()
        for (const style of this.#document.querySelectorAll('style')) {
            const copy = popup.document.createElement('style')
            copy.textContent = style.textContent
            popup.document.head.append(copy)
        }
        popup.document.body.className = 'ed-detached-body'
        popup.document.body.classList.toggle('ed-playing', this.#playing)
        popup.document.body.replaceChildren()

        const host = this.#document.createComment(`panel:${name}`)
        panel.replaceWith(host)
        this.#hosts.set(name, host)
        popup.document.body.append(panel)
        panel.classList.add('ed-detached')
        this.#popups.set(name, popup)
        entry.detached = true
        this.#save()

        const onClose = () => this.attach(name)
        popup.addEventListener('pagehide', onClose)
        const timer = this.#window.setInterval(() => {
            if (popup.closed) {
                this.#window.clearInterval(timer)
                popup.removeEventListener('pagehide', onClose)
                this.attach(name)
            }
        }, 250)
    }

    attach(name: PanelName) {
        const popup = this.#popups.get(name)
        if (!popup) {
            return
        }
        this.#popups.delete(name)
        const panel = this.#panels[name]
        const host = this.#hosts.get(name)
        panel.classList.remove('ed-detached')
        if (host?.parentNode) {
            host.parentNode.insertBefore(panel, host.nextSibling)
            host.remove()
        }
        this.#hosts.delete(name)
        this.#apply(name)
        this.#layout[name].detached = false
        if (!popup.closed) {
            popup.close()
        }
        if (!this.#disposing) {
            this.#save()
        }
    }

    #makeDraggable(name: PanelName) {
        const panel = this.#panels[name]
        const title = panel.querySelector<HTMLElement>('.ed-panel-title')
        if (!title) {
            return
        }
        title.addEventListener('pointerdown', (event) => {
            if (
                event.button !== 0 ||
                (event.target as HTMLElement).closest('button') ||
                this.#popups.has(name)
            ) {
                return
            }
            event.preventDefault()
            const entry = this.#layout[name]
            const startX = event.clientX
            const startY = event.clientY
            const left = entry.left
            const top = entry.top
            title.setPointerCapture(event.pointerId)

            const move = (moveEvent: PointerEvent) => {
                entry.left = Math.max(
                    0,
                    Math.min(
                        this.#window.innerWidth - 60,
                        left + moveEvent.clientX - startX
                    )
                )
                entry.top = Math.max(
                    72,
                    Math.min(
                        this.#window.innerHeight - 60,
                        top + moveEvent.clientY - startY
                    )
                )
                this.#apply(name)
            }
            const up = () => {
                title.removeEventListener('pointermove', move)
                title.removeEventListener('pointerup', up)
                title.removeEventListener('pointercancel', up)
                this.#save()
            }
            title.addEventListener('pointermove', move)
            title.addEventListener('pointerup', up)
            title.addEventListener('pointercancel', up)
        })
    }

    #raise(name: PanelName) {
        if (this.#layout[name].z === this.#nextZ - 1) {
            return
        }
        this.#layout[name].z = this.#nextZ++
        this.#apply(name)
        this.#save()
    }

    #apply(name: PanelName) {
        const panel = this.#panels[name]
        const entry = this.#layout[name]
        panel.style.left = `${entry.left}px`
        panel.style.top = `${entry.top}px`
        panel.style.width = `${entry.width}px`
        panel.style.height = `${entry.height}px`
        panel.style.zIndex = String(entry.z)
    }

    #defaults(): PanelLayout {
        const width = this.#window.innerWidth
        const height = this.#window.innerHeight
        const leftHeight = Math.max(160, (height - 102) / 3)
        return {
            hierarchy: {
                left: 0,
                top: 72,
                width: 240,
                height: leftHeight,
                z: 20,
                visible: true,
                detached: false,
            },
            scenes: {
                left: 0,
                top: 72 + leftHeight,
                width: 240,
                height: leftHeight,
                z: 21,
                visible: true,
                detached: false,
            },
            assets: {
                left: 0,
                top: 72 + leftHeight * 2,
                width: 240,
                height: Math.max(160, height - 94 - leftHeight * 2),
                z: 22,
                visible: true,
                detached: false,
            },
            inspector: {
                left: Math.max(0, width - 280),
                top: 72,
                width: 280,
                height: Math.max(160, height - 94),
                z: 23,
                visible: true,
                detached: false,
            },
        }
    }

    #load(): PanelLayout {
        const defaults = this.#defaults()
        try {
            const stored = JSON.parse(
                this.#window.localStorage.getItem(STORAGE_KEY) ?? '{}'
            ) as Partial<Record<PanelName, Partial<PanelLayoutEntry>>>
            for (const name of PANEL_NAMES) {
                const value = stored[name]
                if (!value) {
                    continue
                }
                const target = defaults[name]
                for (const key of [
                    'left',
                    'top',
                    'width',
                    'height',
                    'z',
                ] as const) {
                    const candidate = value[key]
                    if (
                        typeof candidate === 'number' &&
                        Number.isFinite(candidate)
                    ) {
                        target[key] = candidate
                    }
                }
                target.visible = value.visible !== false
                target.detached = value.detached === true
                target.width = Math.max(180, target.width)
                target.height = Math.max(120, target.height)
                target.left = Math.max(
                    0,
                    Math.min(target.left, this.#window.innerWidth - 60)
                )
                target.top = Math.max(
                    72,
                    Math.min(target.top, this.#window.innerHeight - 60)
                )
            }
        } catch {
            // Invalid layout settings fall back to the default dock.
        }
        return defaults
    }

    #save() {
        try {
            this.#window.localStorage.setItem(
                STORAGE_KEY,
                JSON.stringify(this.#layout)
            )
        } catch {
            // Layout persistence is optional when storage is unavailable.
        }
    }
}
