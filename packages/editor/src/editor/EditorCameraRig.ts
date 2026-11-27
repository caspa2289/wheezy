import { type PerspectiveCamera } from '@wheezy/engine'
import { mat4, vec3 } from 'wgpu-matrix'

const scratchRotation = mat4.identity()
const scratchAxis = vec3.create()
const scratchTarget = vec3.create()
const scratchDelta = vec3.create()
const scratchPosition = vec3.create()

const clamp = (x: number, min: number, max: number) =>
    Math.min(Math.max(x, min), max)
const mod = (x: number, div: number) =>
    x - Math.floor(Math.abs(x) / div) * div * Math.sign(x)

const LOOK_BUTTONS_MASK = 2
const PAN_BUTTONS_MASK = 4

const isTypingTarget = (target: EventTarget | null) => {
    const tag = (target as HTMLElement | null)?.tagName
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
}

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
    analogPanX = 0
    analogPanY = 0

    velocity = vec3.create()

    movementSpeed = 2.5
    panSpeed = 0.01
    boostMultiplier = 3
    frictionCoefficient = 0.99
    rotationSpeed = 0.05

    onSpeedChange?: (speed: number) => void

    #camera: PerspectiveCamera
    #canvas: HTMLCanvasElement
    #looking = false
    #panning = false
    #lookPointerId: number | null = null
    #panPointerId: number | null = null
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
        this.#listen(window, 'blur', this.#resetInput)
        this.#listen(document, 'visibilitychange', this.#onVisibilityChange)
        this.#listen(this.#canvas, 'pointerdown', this.#onPointerDown)
        this.#listen(window, 'pointerup', this.#onPointerUp)
        this.#listen(window, 'pointercancel', this.#resetInput)
        this.#listen(this.#canvas, 'lostpointercapture', this.#onLostCapture)
        this.#listen(this.#canvas, 'pointermove', this.#onPointerMove)
        this.#listen(this.#canvas, 'contextmenu', this.#onContextMenu)
        this.#listen(this.#canvas, 'wheel', this.#onWheel)
    }

    detach() {
        for (const [target, type, handler] of this.#listeners) {
            target.removeEventListener(type, handler)
        }
        this.#listeners.length = 0
        this.#resetInput()
    }

    #listen(
        target: EventTarget,
        type: string,
        handler: EventListenerOrEventListenerObject
    ) {
        target.addEventListener(type, handler)
        this.#listeners.push([target, type, handler])
    }

    #onKeyDown = (event: Event) => {
        if (isTypingTarget(event.target)) {
            return
        }
        this.#setKey((event as KeyboardEvent).code, true)
    }

    #onKeyUp = (event: Event) => {
        this.#setKey((event as KeyboardEvent).code, false)
    }

    #setKey(code: string, down: boolean) {
        if (down && !this.#looking) {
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

    #clearFlight() {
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
        this.velocity.fill(0)
    }

    #stopLooking() {
        this.#looking = false
        this.#lookPointerId = null
        this.#clearFlight()
    }

    #stopPanning() {
        this.#panning = false
        this.#panPointerId = null
        this.analogPanX = 0
        this.analogPanY = 0
    }

    #resetInput = () => {
        this.#stopLooking()
        this.#stopPanning()
    }

    #onVisibilityChange = () => {
        if (document.hidden) {
            this.#resetInput()
        }
    }

    #onPointerDown = (event: Event) => {
        const pointer = event as PointerEvent
        if (pointer.pointerType !== 'mouse') {
            return
        }
        if (pointer.button === 2) {
            pointer.preventDefault()
            this.#looking = true
            this.#lookPointerId = pointer.pointerId
            this.#canvas.setPointerCapture(pointer.pointerId)
        } else if (pointer.button === 1) {
            pointer.preventDefault()
            this.#panning = true
            this.#panPointerId = pointer.pointerId
            this.#canvas.setPointerCapture(pointer.pointerId)
        }
    }

    #onPointerUp = (event: Event) => {
        const pointer = event as PointerEvent
        if (pointer.button === 2 || pointer.pointerId === this.#lookPointerId) {
            this.#stopLooking()
        }
        if (pointer.button === 1 || pointer.pointerId === this.#panPointerId) {
            this.#stopPanning()
        }
    }

    #onLostCapture = (event: Event) => {
        const pointer = event as PointerEvent
        if (pointer.pointerId === this.#lookPointerId) {
            this.#stopLooking()
        }
        if (pointer.pointerId === this.#panPointerId) {
            this.#stopPanning()
        }
    }

    #onPointerMove = (event: Event) => {
        const pointer = event as PointerEvent
        if (pointer.pointerType !== 'mouse') {
            this.analogX += pointer.movementX
            this.analogY += pointer.movementY
            return
        }
        if (this.#looking && pointer.pointerId === this.#lookPointerId) {
            if ((pointer.buttons & LOOK_BUTTONS_MASK) === 0) {
                this.#stopLooking()
                return
            }
            this.analogX += pointer.movementX
            this.analogY += pointer.movementY
        }
        if (this.#panning && pointer.pointerId === this.#panPointerId) {
            if ((pointer.buttons & PAN_BUTTONS_MASK) === 0) {
                this.#stopPanning()
                return
            }
            this.analogPanX += pointer.movementX
            this.analogY += pointer.movementY
        }
    }

    #onContextMenu = (event: Event) => {
        event.preventDefault()
    }

    #onWheel = (event: Event) => {
        if (!this.#looking) {
            return
        }
        event.preventDefault()
        const wheel = event as WheelEvent
        this.movementSpeed = clamp(
            this.movementSpeed * Math.exp(-wheel.deltaY * 0.001),
            0.25,
            60
        )
        this.onSpeedChange?.(this.movementSpeed)
    }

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

        mat4.rotateX(
            mat4.rotationY(camera.yaw, scratchRotation),
            camera.pitch,
            scratchRotation
        )
        vec3.copy(camera.position, scratchPosition)

        if (this.analogPanX !== 0 || this.analogPanY !== 0) {
            mat4.getAxis(scratchRotation, 0, scratchAxis)
            vec3.addScaled(
                scratchPosition,
                scratchAxis,
                -this.analogPanX * this.panSpeed,
                scratchPosition
            )
            mat4.getAxis(scratchRotation, 1, scratchAxis)
            vec3.addScaled(
                scratchPosition,
                scratchAxis,
                this.analogPanY * this.panSpeed,
                scratchPosition
            )
            this.analogPanX = 0
            this.analogPanY = 0
        }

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

        const glide = Math.pow(1 - this.frictionCoefficient, deltaTime)
        vec3.sub(this.velocity, scratchTarget, scratchDelta)
        vec3.addScaled(scratchTarget, scratchDelta, glide, this.velocity)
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
