import { type PerspectiveCamera } from '@wheezy/engine'
import { mat4, vec3 } from 'wgpu-matrix'

// per-frame scratch (module level — the update path allocates nothing)
const scratchRotation = mat4.identity()
const scratchAxis = vec3.create()
const scratchTarget = vec3.create()
const scratchDelta = vec3.create()
const scratchPosition = vec3.create()

const clamp = (x: number, min: number, max: number) =>
    Math.min(Math.max(x, min), max)
const mod = (x: number, div: number) =>
    x - Math.floor(Math.abs(x) / div) * div * Math.sign(x)

/** right mouse button — the look button (LMB stays free for selection) */
const LOOK_BUTTONS_MASK = 2

const isTypingTarget = (target: EventTarget | null) => {
    const tag = (target as HTMLElement | null)?.tagName
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
}

/**
 * Free-fly editor camera driver: RMB-drag mouse-look + WASD/QE-style
 * translation with inertia, boost on Shift. Same math shape as the engine's
 * FPSController free-fly mode, but with editor bindings (RMB instead of LMB,
 * typing-target guard) and REMOVABLE listeners — the rig is constructed and
 * destroyed with editor sessions, unlike the fire-and-forget FPSController.
 * Drives `camera.yaw/pitch/position` and calls `camera.update()`, keeping the
 * PerspectiveCamera fields authoritative.
 */
export class EditorCameraRig {
    moveLeft = false
    moveRight = false
    moveForward = false
    moveBack = false
    moveUp = false
    moveDown = false
    boost = false

    analogX = 0
    analogY = 0

    velocity = vec3.create()

    movementSpeed = 8
    boostMultiplier = 3
    frictionCoefficient = 0.99
    rotationSpeed = 0.05

    #camera: PerspectiveCamera
    #canvas: HTMLCanvasElement
    /** true while the look button (RMB) is held — gates the flight keys */
    #looking = false
    #listeners: Array<
        [EventTarget, string, EventListenerOrEventListenerObject]
    > = []

    constructor(camera: PerspectiveCamera, canvas: HTMLCanvasElement) {
        this.#camera = camera
        this.#canvas = canvas
        this.attach()
    }

    attach() {
        if (this.#listeners.length > 0) {
            return
        }
        this.#listen(window, 'keydown', this.#onKeyDown)
        this.#listen(window, 'keyup', this.#onKeyUp)
        this.#listen(this.#canvas, 'pointerdown', this.#onPointerDown)
        this.#listen(window, 'pointerup', this.#onPointerUp)
        this.#listen(this.#canvas, 'pointermove', this.#onPointerMove)
        this.#listen(this.#canvas, 'contextmenu', this.#onContextMenu)
    }

    detach() {
        for (const [target, type, handler] of this.#listeners) {
            target.removeEventListener(type, handler)
        }
        this.#listeners.length = 0
        this.#looking = false
        this.moveLeft =
            this.moveRight =
            this.moveForward =
            this.moveBack =
            this.moveUp =
            this.moveDown =
            this.boost =
                false
        this.analogX = 0
        this.analogY = 0
    }

    #listen(
        target: EventTarget,
        type: string,
        handler: EventListenerOrEventListenerObject
    ) {
        target.addEventListener(type, handler)
        this.#listeners.push([target, type, handler])
    }

    #onKeyDown = (evt: Event) => {
        if (isTypingTarget(evt.target)) {
            return
        }
        this.#setKey((evt as KeyboardEvent).code, true)
    }

    #onKeyUp = (evt: Event) => {
        if (isTypingTarget(evt.target)) {
            return
        }
        this.#setKey((evt as KeyboardEvent).code, false)
    }

    #setKey(code: string, down: boolean) {
        // flight keys are ONLY live while looking (RMB held) — unmodified
        // W/E/R/F belong to the editor's tool shortcuts
        if (!this.#looking) {
            return
        }
        switch (code) {
            case 'KeyW':
                this.moveForward = down
                break
            case 'KeyS':
                this.moveBack = down
                break
            case 'KeyA':
                this.moveLeft = down
                break
            case 'KeyD':
                this.moveRight = down
                break
            case 'Space':
                this.moveUp = down
                break
            case 'ControlLeft':
                this.moveDown = down
                break
            case 'ShiftLeft':
            case 'ShiftRight':
                this.boost = down
                break
            default:
                break
        }
    }

    #onPointerDown = (evt: Event) => {
        const pointer = evt as PointerEvent
        if (pointer.pointerType === 'mouse' && pointer.button === 2) {
            this.#looking = true
        }
    }

    #onPointerUp = () => {
        this.#looking = false
    }

    #onPointerMove = (evt: Event) => {
        const pointer = evt as PointerEvent
        // mouse: only while the RMB is held; touch/pen: always (drag orbits)
        const looking =
            pointer.pointerType === 'mouse'
                ? (pointer.buttons & LOOK_BUTTONS_MASK) !== 0
                : true
        if (!looking) {
            return
        }
        this.analogX += pointer.movementX
        this.analogY += pointer.movementY
    }

    #onContextMenu = (evt: Event) => {
        // RMB is the look button — never open the browser menu on the canvas
        evt.preventDefault()
    }

    /** dt in engine units (frameDelta / 100), matching every scene script */
    update(deltaTime: number) {
        const camera = this.#camera
        camera.yaw = mod(
            camera.yaw - this.rotationSpeed * this.analogX * deltaTime,
            Math.PI * 2
        )
        camera.pitch = clamp(
            camera.pitch - this.rotationSpeed * this.analogY * deltaTime,
            -Math.PI / 2,
            Math.PI / 2
        )
        this.analogX = 0
        this.analogY = 0

        // yaw around Y, then pitch around X — the PerspectiveCamera.update()
        // composition; the same matrix gives us the movement basis
        mat4.rotateX(
            mat4.rotationY(camera.yaw, scratchRotation),
            camera.pitch,
            scratchRotation
        )

        const deltaRight = this.#sign(this.moveRight, this.moveLeft)
        const deltaBack = this.#sign(this.moveBack, this.moveForward)
        const deltaUp = this.#sign(this.moveUp, this.moveDown)
        scratchTarget.fill(0)
        mat4.getAxis(scratchRotation, 0, scratchAxis)
        vec3.addScaled(scratchTarget, scratchAxis, deltaRight, scratchTarget)
        mat4.getAxis(scratchRotation, 2, scratchAxis)
        vec3.addScaled(scratchTarget, scratchAxis, deltaBack, scratchTarget)
        mat4.getAxis(scratchRotation, 1, scratchAxis)
        vec3.addScaled(scratchTarget, scratchAxis, deltaUp, scratchTarget)
        vec3.normalize(scratchTarget, scratchTarget)
        vec3.mulScalar(
            scratchTarget,
            this.movementSpeed * (this.boost ? this.boostMultiplier : 1),
            scratchTarget
        )

        // frame-rate independent glide toward the target velocity
        const glide = Math.pow(1 - this.frictionCoefficient, deltaTime)
        vec3.sub(this.velocity, scratchTarget, scratchDelta)
        vec3.addScaled(scratchTarget, scratchDelta, glide, this.velocity)

        // integrate the position (xyz only — the position view's w stays 1),
        // then rebuild matrix + view from yaw/pitch/position
        vec3.copy(camera.position, scratchPosition)
        vec3.addScaled(
            scratchPosition,
            this.velocity,
            deltaTime,
            scratchPosition
        )
        vec3.copy(scratchPosition, camera.position)
        camera.update()
    }

    #sign = (positive: boolean, negative: boolean) =>
        (positive ? 1 : 0) - (negative ? 1 : 0)
}
