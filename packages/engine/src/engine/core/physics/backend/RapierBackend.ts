import RAPIER from '@dimforge/rapier3d-compat'
import { type Vec3 } from 'wgpu-matrix'
import {
    type IBackendBodyDesc,
    type IBackendColliderDesc,
    type IBackendRayHit,
    type ICharacterControllerOptions,
    type IPhysicsBackend,
    type TCharacterControllerHandle,
    type TColliderHandle,
    type TColliderShape,
    type TRigidBodyHandle,
} from '../../../types'

const toVector = (v: Vec3): RAPIER.Vector3 => ({
    x: v[0]!,
    y: v[1]!,
    z: v[2]!,
})

const toRotation = (q: number[]): RAPIER.Rotation => ({
    x: q[0]!,
    y: q[1]!,
    z: q[2]!,
    w: q[3]!,
})

/**
 * Rapier (`@dimforge/rapier3d-compat`) implementation of the physics backend.
 * Owns every Rapier object and its WASM lifetime — handles handed out are
 * plain incrementing numbers, mapped to the library objects here. No Rapier
 * type may cross this class's boundary.
 */
export class RapierBackend implements IPhysicsBackend {
    #world?: RAPIER.World
    #eventQueue?: RAPIER.EventQueue
    #bodies = new Map<TRigidBodyHandle, RAPIER.RigidBody>()
    #colliders = new Map<TColliderHandle, RAPIER.Collider>()
    #characterControllers = new Map<
        TCharacterControllerHandle,
        RAPIER.KinematicCharacterController
    >()
    /** Rapier collider handle → owning body's façade handle (contact events) */
    #colliderToBody = new Map<number, TRigidBodyHandle>()
    #nextBodyHandle: TRigidBodyHandle = 1
    #nextColliderHandle: TColliderHandle = 1
    #nextControllerHandle: TCharacterControllerHandle = 1
    #initialized = false

    async init(): Promise<void> {
        if (!this.#initialized) {
            await RAPIER.init()
            this.#initialized = true
        }
    }

    createWorld(gravity: Vec3) {
        this.#world = new RAPIER.World(toVector(gravity))
        // autoDrain=false: events accumulate until drainContactEvents runs, so
        // a frame with several substeps cannot lose events between them (with
        // autoDrain, every step() would discard the previous substep's events
        // before the system's once-per-frame drain)
        this.#eventQueue = new RAPIER.EventQueue(false)
    }

    destroyWorld() {
        // World.free releases every body/collider/joint with it; the
        // character controllers were created from the world and go with it
        this.#world?.free()
        this.#eventQueue?.free()
        this.#world = undefined
        this.#eventQueue = undefined
        this.#bodies.clear()
        this.#colliders.clear()
        this.#colliderToBody.clear()
        this.#characterControllers.clear()
    }

    setGravity(gravity: Vec3) {
        const world = this.#requireWorld()
        world.gravity = toVector(gravity)
    }

    createBody(desc: IBackendBodyDesc): TRigidBodyHandle {
        const world = this.#requireWorld()
        const bodyDesc =
            desc.type === 'dynamic'
                ? RAPIER.RigidBodyDesc.dynamic()
                : desc.type === 'kinematic'
                  ? RAPIER.RigidBodyDesc.kinematicPositionBased()
                  : RAPIER.RigidBodyDesc.fixed()
        bodyDesc
            .setTranslation(
                desc.translation[0]!,
                desc.translation[1]!,
                desc.translation[2]!
            )
            .setRotation(toRotation(desc.rotation))

        const handle = this.#nextBodyHandle++
        this.#bodies.set(handle, world.createRigidBody(bodyDesc))
        return handle
    }

    destroyBody(handle: TRigidBodyHandle) {
        const world = this.#requireWorld()
        const body = this.#bodies.get(handle)
        if (body) {
            // removes the body's colliders with it
            world.removeRigidBody(body)
            this.#bodies.delete(handle)
        }
    }

    createCollider(
        body: TRigidBodyHandle,
        desc: IBackendColliderDesc
    ): TColliderHandle {
        const world = this.#requireWorld()
        const parent = this.#bodies.get(body)
        if (!parent) {
            throw new Error(
                `Wheezy physics: collider references unknown rigid body handle ${body}`
            )
        }

        const { shape } = desc
        const colliderDesc = this.#createColliderDesc(shape)
        colliderDesc
            .setTranslation(desc.offset[0]!, desc.offset[1]!, desc.offset[2]!)
            .setCollisionGroups(desc.collisionGroups)
            // Rapier emits collision events only for opted-in colliders; the
            // façade promises onCollisionEnter/Stay/Exit for every contact
            .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS)
        if (desc.density !== undefined) {
            colliderDesc.setDensity(desc.density)
        }

        const collider = world.createCollider(colliderDesc, parent)
        const handle = this.#nextColliderHandle++
        this.#colliders.set(handle, collider)
        this.#colliderToBody.set(collider.handle, body)
        return handle
    }

    #createColliderDesc(shape: TColliderShape): RAPIER.ColliderDesc {
        switch (shape.type) {
            case 'box':
                return RAPIER.ColliderDesc.cuboid(
                    shape.halfExtents[0]!,
                    shape.halfExtents[1]!,
                    shape.halfExtents[2]!
                )
            case 'sphere':
                return RAPIER.ColliderDesc.ball(shape.radius)
            case 'capsule':
                return RAPIER.ColliderDesc.capsule(
                    shape.halfHeight,
                    shape.radius
                )
            case 'cylinder':
                return RAPIER.ColliderDesc.cylinder(
                    shape.halfHeight,
                    shape.radius
                )
            case 'convexHull': {
                const hull = RAPIER.ColliderDesc.convexHull(shape.points)
                if (!hull) {
                    throw new Error(
                        'Wheezy physics: convexHull collider needs at least 4 non-coplanar points'
                    )
                }
                return hull
            }
            case 'trimesh':
                return RAPIER.ColliderDesc.trimesh(
                    shape.vertices,
                    shape.indices
                )
        }
    }

    destroyCollider(handle: TColliderHandle) {
        const world = this.#requireWorld()
        const collider = this.#colliders.get(handle)
        if (collider) {
            this.#colliderToBody.delete(collider.handle)
            world.removeCollider(collider, false)
            this.#colliders.delete(handle)
        }
    }

    reshapeCollider(handle: TColliderHandle, shape: TColliderShape) {
        this.#requireWorld()
        const collider = this.#colliders.get(handle)
        if (collider) {
            collider.setShape(this.#createShape(shape))
        }
    }

    /** bare rapier shape for live reshapes (primitive shapes only) */
    #createShape(shape: TColliderShape): RAPIER.Shape {
        switch (shape.type) {
            case 'box':
                return new RAPIER.Cuboid(
                    shape.halfExtents[0]!,
                    shape.halfExtents[1]!,
                    shape.halfExtents[2]!
                )
            case 'sphere':
                return new RAPIER.Ball(shape.radius)
            case 'capsule':
                return new RAPIER.Capsule(shape.halfHeight, shape.radius)
            case 'cylinder':
                return new RAPIER.Cylinder(shape.halfHeight, shape.radius)
            default:
                throw new Error(
                    `Wheezy physics: reshape is not supported for '${shape.type}' colliders`
                )
        }
    }

    step(dtSeconds: number) {
        const world = this.#requireWorld()
        world.timestep = dtSeconds
        world.step(this.#eventQueue)
    }

    refreshQueries() {
        const world = this.#requireWorld()
        const timestep = world.timestep
        // a zero timestep leaves newly inserted colliders invisible to ray
        // queries in rapier 0.21 (verified); an infinitesimal one refreshes
        // the broad phase fully at ~1e-8 m/s of velocity drift. No event
        // queue: a synthetic step must not inject contact events.
        world.timestep = 1e-9
        world.step()
        world.timestep = timestep
    }

    drainContactEvents(
        callback: (
            bodyA: TRigidBodyHandle,
            bodyB: TRigidBodyHandle,
            started: boolean
        ) => void
    ) {
        if (!this.#eventQueue) {
            return
        }
        this.#eventQueue.drainCollisionEvents((handle1, handle2, started) => {
            const bodyA = this.#colliderToBody.get(handle1)
            const bodyB = this.#colliderToBody.get(handle2)
            if (bodyA !== undefined && bodyB !== undefined) {
                callback(bodyA, bodyB, started)
            }
        })
    }

    castRay(
        origin: Vec3,
        direction: Vec3,
        maxToi: number,
        collisionGroups: number,
        solid: boolean
    ): IBackendRayHit | undefined {
        const world = this.#requireWorld()
        const ray = new RAPIER.Ray(toVector(origin), toVector(direction))
        const hit = world.castRayAndGetNormal(
            ray,
            maxToi,
            solid,
            undefined,
            collisionGroups
        )
        if (!hit) {
            return undefined
        }
        const body = this.#colliderToBody.get(hit.collider.handle)
        if (body === undefined) {
            return undefined
        }
        return {
            body,
            toi: hit.timeOfImpact,
            normal: [hit.normal.x, hit.normal.y, hit.normal.z],
        }
    }

    isSleeping(handle: TRigidBodyHandle): boolean {
        return this.#bodies.get(handle)?.isSleeping() ?? false
    }

    createCharacterController(
        options: ICharacterControllerOptions
    ): TCharacterControllerHandle {
        const world = this.#requireWorld()
        const controller = world.createCharacterController(
            options.offset ?? 0.01
        )
        if (options.autostep) {
            controller.enableAutostep(
                options.autostep.maxHeight,
                options.autostep.minWidth,
                options.autostep.includeDynamic ?? true
            )
        }
        if (options.maxSlopeClimbAngle !== undefined) {
            controller.setMaxSlopeClimbAngle(options.maxSlopeClimbAngle)
        }
        if (options.minSlopeSlideAngle !== undefined) {
            controller.setMinSlopeSlideAngle(options.minSlopeSlideAngle)
        }
        if (options.snapToGround !== undefined) {
            controller.enableSnapToGround(options.snapToGround)
        }
        if (options.applyImpulsesToDynamicBodies) {
            controller.setApplyImpulsesToDynamicBodies(true)
        }
        const handle = this.#nextControllerHandle++
        this.#characterControllers.set(handle, controller)
        return handle
    }

    destroyCharacterController(handle: TCharacterControllerHandle) {
        const world = this.#requireWorld()
        const controller = this.#characterControllers.get(handle)
        if (controller) {
            world.removeCharacterController(controller)
            this.#characterControllers.delete(handle)
        }
    }

    computeCharacterMovement(
        controller: TCharacterControllerHandle,
        collider: TColliderHandle,
        desiredTranslation: Vec3,
        outMovement: Vec3
    ): boolean {
        const character = this.#characterControllers.get(controller)
        const shape = this.#colliders.get(collider)
        if (!character || !shape) {
            outMovement[0] = 0
            outMovement[1] = 0
            outMovement[2] = 0
            return false
        }
        // the character's own collision layers decide which colliders are
        // obstacles (a WORLD-filtered character walks through DEBRIS, etc.)
        character.computeColliderMovement(
            shape,
            toVector(desiredTranslation),
            undefined,
            shape.collisionGroups()
        )
        const movement = character.computedMovement()
        outMovement[0] = movement.x
        outMovement[1] = movement.y
        outMovement[2] = movement.z
        return character.computedGrounded()
    }

    readBodyPose(
        handle: TRigidBodyHandle,
        outTranslation: Vec3,
        outRotation: number[]
    ) {
        const body = this.#bodies.get(handle)
        if (!body) {
            return
        }
        const t = body.translation()
        outTranslation[0] = t.x
        outTranslation[1] = t.y
        outTranslation[2] = t.z
        const r = body.rotation()
        outRotation[0] = r.x
        outRotation[1] = r.y
        outRotation[2] = r.z
        outRotation[3] = r.w
    }

    setBodyPose(
        handle: TRigidBodyHandle,
        translation: Vec3,
        rotation: number[]
    ) {
        const body = this.#bodies.get(handle)
        if (!body) {
            return
        }
        if (body.isKinematic()) {
            // kinematic targets are consumed by the next step
            body.setNextKinematicTranslation(toVector(translation))
            body.setNextKinematicRotation(toRotation(rotation))
        } else {
            body.setTranslation(toVector(translation), true)
            body.setRotation(toRotation(rotation), true)
        }
    }

    setBodyTranslation(handle: TRigidBodyHandle, translation: Vec3) {
        const body = this.#bodies.get(handle)
        if (!body) {
            return
        }
        if (body.isKinematic()) {
            body.setNextKinematicTranslation(toVector(translation))
        } else {
            body.setTranslation(toVector(translation), true)
        }
    }

    #requireWorld(): RAPIER.World {
        if (!this.#world) {
            throw new Error(
                'Wheezy physics: the physics world is not initialized — await scene.init() before stepping or creating bodies'
            )
        }
        return this.#world
    }
}
