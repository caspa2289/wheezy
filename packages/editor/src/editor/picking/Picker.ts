import { type IScene } from '@wheezy/engine'
import { vec3 } from 'wgpu-matrix'
import {
    EDITOR_PICK_LAYERS,
    GIZMO_PICK_LAYERS,
    type PickProxies,
} from './PickProxies'
import { screenRay, type IScreenRay } from './screenRay'

/**
 * Viewport picking: LMB click → mouse ray → `physics.raycast` against the
 * EDITOR-layer pick proxies (the user-mandated picking path — no bespoke
 * intersection math). Gizmo-anchored proxies (GIZMO layer, meshless light
 * nodes) are raycast FIRST while light gizmos are visible, so a gizmo wins
 * against scene geometry it overlaps. Click vs camera-drag is disambiguated
 * by a 4px movement threshold between pointerdown and pointerup; the look
 * button is RMB so LMB is free for selection.
 */

const CLICK_SLOP_PX = 4
const PICK_DISTANCE = 1000

export interface IPickerHandlers {
    onSelect: (nodeId: string | null) => void
}

export interface IPickerOptions {
    /** whether gizmo-anchored (GIZMO-layer) proxies are visible/pickable */
    gizmoProxiesVisible?: () => boolean
}

export class Picker {
    #scene: IScene
    #canvas: HTMLCanvasElement
    #proxies: PickProxies
    #handlers: IPickerHandlers
    #options: IPickerOptions
    #ray: IScreenRay = { origin: vec3.create(), direction: vec3.create() }
    #downX = 0
    #downY = 0
    #downButton = -1
    #listeners: Array<
        [EventTarget, string, EventListenerOrEventListenerObject]
    > = []

    constructor(
        scene: IScene,
        canvas: HTMLCanvasElement,
        proxies: PickProxies,
        handlers: IPickerHandlers,
        options?: IPickerOptions
    ) {
        this.#scene = scene
        this.#canvas = canvas
        this.#proxies = proxies
        this.#handlers = handlers
        this.#options = options ?? {}
        this.#listen(canvas, 'pointerdown', this.#onPointerDown)
        // pointerup on window: a click released just outside the canvas
        // (over a docked panel) still completes the selection
        this.#listen(window, 'pointerup', this.#onPointerUp)
    }

    detach() {
        for (const [target, type, handler] of this.#listeners) {
            target.removeEventListener(type, handler)
        }
        this.#listeners.length = 0
    }

    #listen(
        target: EventTarget,
        type: string,
        handler: EventListenerOrEventListenerObject
    ) {
        target.addEventListener(type, handler)
        this.#listeners.push([target, type, handler])
    }

    #onPointerDown = (evt: Event) => {
        const pointer = evt as PointerEvent
        this.#downX = pointer.clientX
        this.#downY = pointer.clientY
        this.#downButton = pointer.button
    }

    #onPointerUp = (evt: Event) => {
        const pointer = evt as PointerEvent
        if (this.#downButton !== 0 || pointer.button !== 0) {
            return
        }
        const moved = Math.hypot(
            pointer.clientX - this.#downX,
            pointer.clientY - this.#downY
        )
        this.#downButton = -1
        if (moved > CLICK_SLOP_PX) {
            return
        }
        this.#handlers.onSelect(this.pickAt(pointer.clientX, pointer.clientY))
    }

    /**
     * Casts a ray from the given client (CSS pixel) position through the
     * active camera and returns the document node id whose pick proxy was
     * hit first — or null for empty space. Exposed for headless tests.
     */
    pickAt(clientX: number, clientY: number): string | null {
        const ray = screenRay(
            this.#scene,
            this.#canvas,
            clientX,
            clientY,
            this.#ray
        )
        if (!ray) {
            return null
        }
        // gizmo-anchored proxies take priority over scene-geometry proxies
        if (this.#options.gizmoProxiesVisible?.()) {
            const gizmoHit = this.#scene.physics.raycast(
                ray.origin,
                ray.direction,
                PICK_DISTANCE,
                { layers: { ...GIZMO_PICK_LAYERS } }
            )
            if (gizmoHit) {
                const nodeId = this.#proxies.nodeIdFor(gizmoHit.gameObject.id)
                if (nodeId) {
                    return nodeId
                }
            }
        }
        const hit = this.#scene.physics.raycast(
            ray.origin,
            ray.direction,
            PICK_DISTANCE,
            { layers: { ...EDITOR_PICK_LAYERS } }
        )
        if (!hit) {
            return null
        }
        return this.#proxies.nodeIdFor(hit.gameObject.id) ?? null
    }
}
