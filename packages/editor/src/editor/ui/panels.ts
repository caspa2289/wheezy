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

const STORAGE_KEY = 'wheezy-editor-layout-v3'
const PANEL_NAMES: PanelName[] = ['hierarchy', 'scenes', 'assets', 'inspector']
const PANEL_TOP = 68
const PANEL_BOTTOM = 52
const PANEL_EDGE = 12
const PANEL_MIN_WIDTH = 200
const PANEL_MIN_HEIGHT = 120

function constrainToWorkspace(hostWindow: Window, entry: PanelLayoutEntry) {
    const maxLeft = Math.max(
        PANEL_EDGE,
        hostWindow.innerWidth - entry.width - PANEL_EDGE
    )
    const maxTop = Math.max(
        PANEL_TOP,
        hostWindow.innerHeight - entry.height - PANEL_BOTTOM
    )
    entry.left = Math.max(PANEL_EDGE, Math.min(entry.left, maxLeft))
    entry.top = Math.max(PANEL_TOP, Math.min(entry.top, maxTop))
    entry.width = Math.min(
        entry.width,
        Math.max(
            PANEL_MIN_WIDTH,
            hostWindow.innerWidth - entry.left - PANEL_EDGE
        )
    )
    entry.height = Math.min(
        entry.height,
        Math.max(
            PANEL_MIN_HEIGHT,
            hostWindow.innerHeight - entry.top - PANEL_BOTTOM
        )
    )
}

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
        this.#window.addEventListener('resize', () => {
            for (const name of PANEL_NAMES) {
                if (this.#popups.has(name)) {
                    continue
                }
                constrainToWorkspace(this.#window, this.#layout[name])
                this.#apply(name)
            }
            this.#save()
        })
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

    reset() {
        const defaults = this.#defaults()
        for (const name of PANEL_NAMES) {
            this.attach(name)
            Object.assign(this.#layout[name], defaults[name])
            this.#panels[name].hidden = false
            this.#apply(name)
        }
        this.#nextZ = Math.max(
            ...PANEL_NAMES.map((name) => this.#layout[name].z + 1)
        )
        this.#save()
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
        panel.style.maxWidth = 'none'
        panel.style.maxHeight = 'none'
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
                entry.left = left + moveEvent.clientX - startX
                entry.top = top + moveEvent.clientY - startY
                constrainToWorkspace(this.#window, entry)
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
        panel.style.maxWidth = `${Math.max(
            PANEL_MIN_WIDTH,
            this.#window.innerWidth - entry.left - PANEL_EDGE
        )}px`
        panel.style.maxHeight = `${Math.max(
            PANEL_MIN_HEIGHT,
            this.#window.innerHeight - entry.top - PANEL_BOTTOM
        )}px`
        panel.style.zIndex = String(entry.z)
    }

    #defaults(): PanelLayout {
        const width = this.#window.innerWidth
        const height = this.#window.innerHeight
        const available = Math.max(360, height - PANEL_TOP - PANEL_BOTTOM)
        const leftHeight = Math.max(120, (available - 20) / 3)
        return {
            hierarchy: {
                left: PANEL_EDGE,
                top: PANEL_TOP,
                width: 248,
                height: leftHeight,
                z: 20,
                visible: true,
                detached: false,
            },
            scenes: {
                left: PANEL_EDGE,
                top: PANEL_TOP + leftHeight + 10,
                width: 248,
                height: leftHeight,
                z: 21,
                visible: true,
                detached: false,
            },
            assets: {
                left: PANEL_EDGE,
                top: PANEL_TOP + (leftHeight + 10) * 2,
                width: 248,
                height: Math.max(120, available - leftHeight * 2 - 20),
                z: 22,
                visible: true,
                detached: false,
            },
            inspector: {
                left: Math.max(PANEL_EDGE, width - 300 - PANEL_EDGE),
                top: PANEL_TOP,
                width: 300,
                height: available,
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
                target.width = Math.max(PANEL_MIN_WIDTH, target.width)
                target.height = Math.max(PANEL_MIN_HEIGHT, target.height)
                constrainToWorkspace(this.#window, target)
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
