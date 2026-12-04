import { mat4, vec3 } from 'wgpu-matrix'
import {
    type ICharacterController,
    type IGameObject,
    type PerspectiveCamera,
} from '@wheezy/engine'
import { Stuff } from '@wheezy/engine/src/utils/Stuff'

export interface FPSControllerProps {
    canvas: HTMLCanvasElement
    gameObject: IGameObject
    /**
     * Optional physics binding (root-body mode): when set, movement is swept
     * through the CharacterController against the physics world — gravity,
     * jumping (Space while grounded), sliding along obstacles — instead of
     * free flight, and the GameObject's position comes from the physics pose
     * sync (the controller only writes mouse-look rotation itself). The
     * GameObject needs a kinematic RigidBody + Collider; see CharacterController.
     */
    character?: ICharacterController
    /** Camera receiving pitch in grounded mode; the body itself only yaws. */
    camera?: PerspectiveCamera
}

// per-frame scratch: the yaw/pitch rotation and one axis vector reused for
// all three basis columns
const scratchRotation = mat4.create()
const scratchAxis = vec3.create()
// grounded-mode scratch: yaw-only rotation, wish velocity and the swept delta
const scratchYawRotation = mat4.create()
const scratchWish = vec3.create()
const scratchDesired = vec3.create()

/** small downward bias while grounded so the ground probe stays in contact */
const GROUNDED_BIAS = -0.001

//FIXME: refactor when input controller is in place

export class FPSController {
    moveLeft = false
    moveRight = false
    moveForward = false
    moveBack = false
    moveUp = false
    moveDown = false

    analogX = 0
    analogY = 0

    velocity = vec3.create()

    yaw = 0
    pitch = 0

    movementSpeed = 5
    frictionCoefficient = 0.9
    rotationSpeed = 0.5

    /** physics binding; assign after construction to switch fly → grounded */
    character?: ICharacterController
    /** grounded mode: gravity in world units/s² and jump launch speed */
    gravity = -9.81
    jumpSpeed = 4
    /** grounded mode: result of the last character move */
    grounded = false

    #verticalVelocity = 0
    #active = true
    #cameraOwnsPitch = false

    canvas: HTMLCanvasElement
    gameObject: IGameObject
    camera?: PerspectiveCamera

    #listeners: Array<
        [EventTarget, string, EventListenerOrEventListenerObject]
    > = []

    constructor(props: FPSControllerProps) {
        this.canvas = props.canvas
        this.gameObject = props.gameObject
        this.character = props.character
        this.camera = props.camera

        // adopt the object's current orientation (e.g. from pointAt) so the
        // first update() doesn't snap it back to yaw/pitch zero
        const matrix = this.gameObject.transform?.matrix
        if (matrix) {
            this.yaw = Math.atan2(matrix[8]!, matrix[10]!)
            this.pitch = -Math.asin(matrix[9]!)
        }

        this.#listen(window, 'keydown', this.#onKeyDown)
        this.#listen(window, 'keyup', this.#onKeyUp)
        this.#listen(this.canvas, 'pointermove', this.#onPointerMove)
    }

    activate() {
        this.#active = true
    }

    deactivate() {
        this.#active = false
        this.moveLeft = this.moveRight = false
        this.moveForward = this.moveBack = false
        this.moveUp = this.moveDown = false
        this.analogX = this.analogY = 0
    }

    destroy() {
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

    #setKey(code: string, down: boolean) {
        switch (code) {
            case 'KeyA':
                this.moveLeft = down
                break
            case 'KeyD':
                this.moveRight = down
                break
            case 'KeyS':
                this.moveBack = down
                break
            case 'KeyW':
                this.moveForward = down
                break
            case 'Space':
                this.moveUp = down
                break
            case 'ControlLeft':
                this.moveDown = down
                break
        }
    }

    #onKeyDown = (event: Event) => {
        if (this.#active) this.#setKey((event as KeyboardEvent).code, true)
    }

    #onKeyUp = (event: Event) => {
        if (this.#active) this.#setKey((event as KeyboardEvent).code, false)
    }

    #onPointerMove = (event: Event) => {
        if (!this.#active) return
        const pointer = event as PointerEvent
        const mouseDown =
            pointer.pointerType === 'mouse' ? (pointer.buttons & 1) !== 0 : true
        if (mouseDown) {
            this.analogX += pointer.movementX
            this.analogY += pointer.movementY
        }
    }

    #getSign = (positive: boolean, negative: boolean) =>
        (positive ? 1 : 0) - (negative ? 1 : 0)

    update(deltaTime: number) {
        if (!this.#active) return
        this.yaw = Stuff.mod(
            this.yaw - this.rotationSpeed * this.analogX * deltaTime,
            Math.PI * 2
        )
        this.pitch = Stuff.clamp(
            this.pitch - this.rotationSpeed * this.analogY * deltaTime,
            -Math.PI / 2,
            Math.PI / 2
        )
        this.analogX = 0
        this.analogY = 0

        const transform = this.gameObject.transform
        if (!transform) {
            return
        }

        // Free flight pitches the whole rig. Grounded mode splits this into
        // body yaw and camera pitch below so the capsule remains upright.
        mat4.rotateX(
            mat4.rotationY(this.yaw, scratchRotation),
            this.pitch,
            scratchRotation
        )

        if (this.character) {
            this.#updateGrounded(transform, deltaTime)
            return
        }
        if (this.#cameraOwnsPitch && this.camera) {
            this.camera.yaw = 0
            this.camera.pitch = 0
            this.camera.update()
            this.#cameraOwnsPitch = false
        }

        const targetVelocity = vec3.create()
        const deltaRight = this.#getSign(this.moveRight, this.moveLeft)
        const deltaBack = this.#getSign(this.moveBack, this.moveForward)
        const deltaUp = this.#getSign(this.moveUp, this.moveDown)
        mat4.getAxis(scratchRotation, 0, scratchAxis)
        vec3.addScaled(targetVelocity, scratchAxis, deltaRight, targetVelocity)
        mat4.getAxis(scratchRotation, 2, scratchAxis)
        vec3.addScaled(targetVelocity, scratchAxis, deltaBack, targetVelocity)
        mat4.getAxis(scratchRotation, 1, scratchAxis)
        vec3.addScaled(targetVelocity, scratchAxis, deltaUp, targetVelocity)
        vec3.normalize(targetVelocity, targetVelocity)
        vec3.mulScalar(targetVelocity, this.movementSpeed, targetVelocity)

        this.velocity = Stuff.lerp(
            targetVelocity,
            this.velocity,
            Math.pow(1 - this.frictionCoefficient, deltaTime)
        )

        // write the pose into the transform: the rotation in place (the
        // matrix buffer is aliased by the camera column views), then the
        // integrated position — vec3 ops on the 4-float position view leave
        // its w untouched
        const position = vec3.copy(transform.position)
        mat4.copy(scratchRotation, transform.matrix)
        vec3.addScaled(position, this.velocity, deltaTime, position)
        vec3.copy(position, transform.position)
    }

    /**
     * Grounded mode (root-body): yaw goes into the body Transform while pitch
     * stays on the camera, keeping the capsule upright. The position column is
     * preserved because physics writes the simulated pose after `move`.
     * Horizontal wish direction also uses yaw only; Space jumps while grounded
     * and gravity is integrated in real seconds.
     */
    #updateGrounded(transform: IGameObject['transform'], deltaTime: number) {
        const dtSeconds = deltaTime

        mat4.rotationY(this.yaw, scratchYawRotation)
        const position = vec3.copy(transform.position)
        mat4.copy(scratchYawRotation, transform.matrix)
        vec3.copy(position, transform.position)
        if (this.camera) {
            this.camera.yaw = 0
            this.camera.pitch = this.pitch
            this.camera.update()
            this.#cameraOwnsPitch = true
        }

        const deltaRight = this.#getSign(this.moveRight, this.moveLeft)
        const deltaBack = this.#getSign(this.moveBack, this.moveForward)
        vec3.zero(scratchWish)
        mat4.getAxis(scratchYawRotation, 0, scratchAxis)
        vec3.addScaled(scratchWish, scratchAxis, deltaRight, scratchWish)
        mat4.getAxis(scratchYawRotation, 2, scratchAxis)
        vec3.addScaled(scratchWish, scratchAxis, deltaBack, scratchWish)
        if (deltaRight !== 0 || deltaBack !== 0) {
            vec3.normalize(scratchWish, scratchWish)
        }

        if (this.moveUp && this.grounded) {
            this.#verticalVelocity = this.jumpSpeed
        }
        this.#verticalVelocity += this.gravity * dtSeconds

        vec3.mulScalar(
            scratchWish,
            this.movementSpeed * dtSeconds,
            scratchDesired
        )
        scratchDesired[1] =
            this.#verticalVelocity * dtSeconds +
            (this.grounded && this.#verticalVelocity <= 0 ? GROUNDED_BIAS : 0)

        this.grounded = this.character!.move(scratchDesired)
        if (this.grounded && this.#verticalVelocity < 0) {
            this.#verticalVelocity = 0
        }
    }
}
