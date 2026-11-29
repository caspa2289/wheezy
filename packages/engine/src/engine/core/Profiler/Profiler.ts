export const PROFILER_METRICS = [
    'fps',
    'frame',
    'sceneUpdate',
    'animation',
    'physics',
    'audio',
    'uploads',
    'traverse',
    'encode',
    'submit',
    'gpu geometry',
    'gpu shadow',
    'gpu culling',
    'gpu lighting',
    'gpu skybox',
    'gpu tonemap',
    'gpu fxaa',
] as const

export type ProfilerMetric = string

interface Sample {
    t: number
    v: number
}

interface SampleRing {
    values: Sample[]
    next: number
    count: number
}

const AVERAGE_WINDOW_MS = 10_000
const SAMPLE_CAPACITY = 2400
const HUD_UPDATE_INTERVAL_MS = 500
const STORAGE_KEY = 'wheezy-profiler'
const GIZMOS_STORAGE_KEY = 'wheezy-profiler-gizmos'
const COLLIDER_GIZMOS_STORAGE_KEY = 'wheezy-profiler-collider-gizmos'

const isProduction = (): boolean => {
    try {
        return process.env.NODE_ENV === 'production'
    } catch {
        return false
    }
}

const resolveEnabled = (): boolean => {
    if (isProduction()) return false

    try {
        const param = new URLSearchParams(window.location.search).get(
            'profiler'
        )
        if (param === 'off' || param === 'on') {
            localStorage.setItem(STORAGE_KEY, param)
            return param === 'on'
        }
        return localStorage.getItem(STORAGE_KEY) !== 'off'
    } catch {
        return true
    }
}

// light gizmos default to on in dev (like the HUD itself)
const resolveGizmosEnabled = (): boolean => {
    if (isProduction()) return false

    try {
        return localStorage.getItem(GIZMOS_STORAGE_KEY) !== 'off'
    } catch {
        return true
    }
}

// collider gizmos follow the same dev-default-on rule
const resolveColliderGizmosEnabled = (): boolean => {
    if (isProduction()) return false

    try {
        return localStorage.getItem(COLLIDER_GIZMOS_STORAGE_KEY) !== 'off'
    } catch {
        return true
    }
}

class ProfilerImpl {
    public enabled: boolean
    /** toggles the per-light debug gizmos (editor runtime's LightGizmo, via registerDefaultGizmos); HUD checkbox below */
    public gizmosEnabled: boolean
    /** toggles the per-collider debug gizmos (editor runtime's PhysicsGizmo, via registerDefaultGizmos); HUD checkbox below */
    public colliderGizmosEnabled: boolean

    #samples = new Map<ProfilerMetric, SampleRing>()
    #hud?: HTMLDivElement
    #cells = new Map<
        ProfilerMetric,
        { last: HTMLTableCellElement; avg: HTMLTableCellElement }
    >()
    #updateTimer?: ReturnType<typeof setInterval>

    constructor() {
        this.enabled = resolveEnabled()
        this.gizmosEnabled = resolveGizmosEnabled()
        this.colliderGizmosEnabled = resolveColliderGizmosEnabled()
        if (this.enabled) {
            ;(window as any).WheezyProfiler = this
        }
    }

    public setGizmosEnabled(enabled: boolean) {
        this.gizmosEnabled = enabled

        try {
            localStorage.setItem(GIZMOS_STORAGE_KEY, enabled ? 'on' : 'off')
        } catch {
            // storage unavailable (private mode etc.), toggle stays session-only
        }
    }

    public setColliderGizmosEnabled(enabled: boolean) {
        this.colliderGizmosEnabled = enabled

        try {
            localStorage.setItem(
                COLLIDER_GIZMOS_STORAGE_KEY,
                enabled ? 'on' : 'off'
            )
        } catch {
            // storage unavailable (private mode etc.), toggle stays session-only
        }
    }

    public sample(metric: ProfilerMetric, value: number) {
        if (!this.enabled) return
        if (this.#hud && !this.#cells.has(metric)) {
            this.#addMetricRow(metric)
        }

        let ring = this.#samples.get(metric)
        if (!ring) {
            ring = { values: [], next: 0, count: 0 }
            this.#samples.set(metric, ring)
        }
        const sample = ring.values[ring.next] ?? { t: 0, v: 0 }
        sample.t = performance.now()
        sample.v = value
        ring.values[ring.next] = sample
        ring.next = (ring.next + 1) % SAMPLE_CAPACITY
        ring.count = Math.min(ring.count + 1, SAMPLE_CAPACITY)
    }

    public start() {
        if (!this.enabled || this.#hud) return
        this.#createHud()
    }

    /**
     * Explicitly spawns the profiler (HUD + sampling) — a simple API call,
     * independent of the URL param / localStorage auto-config, and it does
     * NOT persist anything (session-only). Idempotent. Editors/games call
     * this when they want the profiler (e.g. play mode only).
     */
    public spawn() {
        this.enabled = true
        ;(window as any).WheezyProfiler = this
        this.start()
    }

    /**
     * Explicitly removes the profiler (HUD destroyed, sampling stopped) —
     * session-only, does not touch the persisted auto-config.
     */
    public despawn() {
        this.enabled = false
        this.#destroyHud()
    }

    public setEnabled(enabled: boolean) {
        try {
            localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off')
        } catch {
            // storage unavailable (private mode etc.), toggle stays session-only
        }

        if (enabled) {
            this.spawn()
        } else {
            this.despawn()
        }
    }

    public toggle() {
        this.setEnabled(!this.enabled)
    }

    #createHud() {
        const container = document.createElement('div')
        container.style.cssText = [
            'position:fixed',
            'top:8px',
            'right:8px',
            'z-index:9999',
            'pointer-events:auto',
            'font:12px/1.5 monospace',
            'color:#0f0',
            'background:rgba(0,0,0,0.7)',
            'border:1px solid rgba(0,255,0,0.3)',
            'border-radius:4px',
            'padding:4px 8px',
        ].join(';')

        // title bar: drag handle (everywhere except the button) + collapse toggle
        const titleBar = document.createElement('div')
        titleBar.style.cssText = [
            'display:flex',
            'align-items:center',
            'justify-content:space-between',
            'gap:8px',
            'cursor:move',
            'touch-action:none',
            'user-select:none',
            'margin-bottom:2px',
        ].join(';')

        const title = document.createElement('span')
        title.textContent = 'wheezy profiler'
        title.style.fontWeight = 'bold'
        titleBar.appendChild(title)

        const collapseBtn = document.createElement('button')
        collapseBtn.type = 'button'
        collapseBtn.textContent = '-'
        collapseBtn.title = 'collapse / expand (drag the title bar to move)'
        collapseBtn.style.cssText = [
            'cursor:pointer',
            'background:transparent',
            'border:1px solid rgba(0,255,0,0.4)',
            'color:#0f0',
            'font:inherit',
            'line-height:1',
            'padding:0 5px',
            'border-radius:3px',
        ].join(';')
        titleBar.appendChild(collapseBtn)

        const table = document.createElement('table')
        table.style.borderCollapse = 'collapse'

        const headRow = table.insertRow()
        for (const text of ['metric', 'last', 'avg 10s']) {
            const cell = headRow.insertCell()
            cell.textContent = text
            cell.style.cssText = 'text-align:right;padding:0 6px'
        }
        headRow.cells[0]!.style.textAlign = 'left'

        for (const metric of PROFILER_METRICS) {
            this.#addMetricRow(metric, table)
        }

        collapseBtn.addEventListener('click', () => {
            const collapsed = table.style.display === 'none'
            table.style.display = collapsed ? '' : 'none'
            collapseBtn.textContent = collapsed ? '-' : '+'
        })

        this.#makeDraggable(container, titleBar, collapseBtn)

        // light gizmos toggle (read by the gizmo syncers registerDefaultGizmos adds to scene.gizmoSyncers)
        const gizmoRow = document.createElement('label')
        gizmoRow.style.cssText =
            'display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;margin-top:2px'
        const gizmoCheckbox = document.createElement('input')
        gizmoCheckbox.type = 'checkbox'
        gizmoCheckbox.checked = this.gizmosEnabled
        gizmoCheckbox.style.cursor = 'pointer'
        gizmoCheckbox.addEventListener('change', () => {
            this.setGizmosEnabled(gizmoCheckbox.checked)
        })
        gizmoRow.appendChild(gizmoCheckbox)
        gizmoRow.appendChild(document.createTextNode('light gizmos'))

        // collider gizmos toggle (read by the gizmo syncers registerDefaultGizmos adds to scene.gizmoSyncers)
        const colliderGizmoRow = document.createElement('label')
        colliderGizmoRow.style.cssText =
            'display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;margin-top:2px'
        const colliderGizmoCheckbox = document.createElement('input')
        colliderGizmoCheckbox.type = 'checkbox'
        colliderGizmoCheckbox.checked = this.colliderGizmosEnabled
        colliderGizmoCheckbox.style.cursor = 'pointer'
        colliderGizmoCheckbox.addEventListener('change', () => {
            this.setColliderGizmosEnabled(colliderGizmoCheckbox.checked)
        })
        colliderGizmoRow.appendChild(colliderGizmoCheckbox)
        colliderGizmoRow.appendChild(document.createTextNode('collider gizmos'))

        container.appendChild(titleBar)
        container.appendChild(table)
        container.appendChild(gizmoRow)
        container.appendChild(colliderGizmoRow)
        document.body.appendChild(container)

        this.#hud = container
        this.#updateTimer = setInterval(
            () => this.#updateHud(),
            HUD_UPDATE_INTERVAL_MS
        )
        this.#updateHud()
    }

    #addMetricRow(metric: ProfilerMetric, table?: HTMLTableElement) {
        const target = table ?? this.#hud?.querySelector('table')
        if (!target || this.#cells.has(metric)) {
            return
        }
        const row = target.insertRow()
        const label = row.insertCell()
        label.textContent = metric
        label.style.cssText = 'text-align:left;padding:0 6px'
        const last = row.insertCell()
        const avg = row.insertCell()
        for (const cell of [last, avg]) {
            cell.textContent = 'n/a'
            cell.style.cssText = 'text-align:right;padding:0 6px'
        }
        this.#cells.set(metric, { last, avg })
    }

    #makeDraggable(
        container: HTMLDivElement,
        handle: HTMLElement,
        ignore: HTMLElement
    ) {
        handle.addEventListener('pointerdown', (down: PointerEvent) => {
            // let clicks on the collapse button through without starting a drag
            if (ignore.contains(down.target as Node)) return
            down.preventDefault()

            const rect = container.getBoundingClientRect()
            // switch from top/right anchoring to left/top so dragging is stable
            container.style.left = `${rect.left}px`
            container.style.top = `${rect.top}px`
            container.style.right = 'auto'

            const startX = down.clientX
            const startY = down.clientY
            const originLeft = rect.left
            const originTop = rect.top

            handle.setPointerCapture(down.pointerId)

            const onMove = (move: PointerEvent) => {
                const maxLeft = Math.max(
                    0,
                    window.innerWidth - container.offsetWidth
                )
                const maxTop = Math.max(
                    0,
                    window.innerHeight - container.offsetHeight
                )
                const nextLeft = Math.min(
                    Math.max(0, originLeft + (move.clientX - startX)),
                    maxLeft
                )
                const nextTop = Math.min(
                    Math.max(0, originTop + (move.clientY - startY)),
                    maxTop
                )
                container.style.left = `${nextLeft}px`
                container.style.top = `${nextTop}px`
            }

            const onUp = (up: PointerEvent) => {
                handle.releasePointerCapture(up.pointerId)
                handle.removeEventListener('pointermove', onMove)
                handle.removeEventListener('pointerup', onUp)
                handle.removeEventListener('pointercancel', onUp)
            }

            handle.addEventListener('pointermove', onMove)
            handle.addEventListener('pointerup', onUp)
            handle.addEventListener('pointercancel', onUp)
        })
    }

    #destroyHud() {
        if (this.#updateTimer !== undefined) {
            clearInterval(this.#updateTimer)
            this.#updateTimer = undefined
        }
        this.#hud?.remove()
        this.#hud = undefined
        this.#cells.clear()
        this.#samples.clear()
    }

    #format(metric: ProfilerMetric, value: number): string {
        return metric === 'fps'
            ? `${value.toFixed(1)} fps`
            : `${value.toFixed(2)} ms`
    }

    #updateHud() {
        const now = performance.now()

        for (const [metric, cells] of this.#cells) {
            const ring = this.#samples.get(metric)
            if (!ring || ring.count === 0) {
                cells.last.textContent = 'n/a'
                cells.avg.textContent = 'n/a'
                continue
            }

            const cutoff = now - AVERAGE_WINDOW_MS
            let sum = 0
            let count = 0
            for (let i = 0; i < ring.count; i++) {
                const sample = ring.values[i]!
                if (sample.t >= cutoff) {
                    sum += sample.v
                    count++
                }
            }
            if (count === 0) {
                cells.last.textContent = 'n/a'
                cells.avg.textContent = 'n/a'
                continue
            }
            const last =
                ring.values[
                    (ring.next - 1 + SAMPLE_CAPACITY) % SAMPLE_CAPACITY
                ]!

            cells.last.textContent = this.#format(metric, last.v)
            cells.avg.textContent = this.#format(metric, sum / count)
        }
    }
}

export const Profiler = new ProfilerImpl()
