import { mat4, vec3, type Mat4, type Vec3 } from 'wgpu-matrix'
import {
    EntityTypes,
    type ICharacterController,
    type ICharacterControllerOptions,
    type ICollider,
    type IGameObject,
    type IPhysicsBackend,
    type IPhysicsInitContext,
    type IPhysicsSystem,
    type IRaycastHit,
    type IRaycastOptions,
    type IRigidBody,
    type TCharacterControllerHandle,
    type TColliderShape,
    type TRigidBodyHandle,
    type TPhysicsContactCallback,
} from '../../../types'
import { type IObjectManager } from '../../../types/core/ObjectManager'
import { RapierBackend } from '../backend/RapierBackend'
import {
    DEFAULT_COLLISION_LAYERS,
    packCollisionLayers,
} from '../CollisionLayers'
import { mat4ToQuat, quatToMat4 } from '../pose'

/** engine dt (frameDelta / 100) to real seconds — the AnimationSystem convention */
const DT_TO_SECONDS = 0.1
const FIXED_STEP_SECONDS = 1 / 60
/** caps catch-up after a tab switch/stall; the surplus time is dropped */
const MAX_SUBSTEPS_PER_FRAME = 5

const scratchTranslation = vec3.create()
const scratchRotation = [0, 0, 0, 1]
const scratchMovement = vec3.create()
const scratchScale: [number, number, number] = [1, 1, 1]
// world-pose composition scratch (bodies under non-identity parents)
const scratchWorldMatrix = mat4.identity()
const scratchParentWorld = mat4.identity()
const scratchInverseParentWorld = mat4.identity()
const scratchLocal = mat4.identity()

/**
 * Scene-owned physics director (peer of AnimationSystem). Steps the backend
 * world at a fixed 60 Hz with an accumulator, drains contact events, then
 * syncs every non-static body's pose into its GameObject's Transform — IN
 * PLACE, overwriting the full matrix. Bodies simulate rigid: the write-back
 * re-applies the PER-AXIS LOCAL scale captured at body creation (uniform and
 * non-uniform editor scaling survive the round trip) on top of whatever
 * scale the parent chain contributes. Collider shapes do NOT inherit the
 * node's scale in rapier, so creation bakes the node's world scale into the
 * shape dimensions (Unity-like: what you see is what collides).
 * Bodies already asleep before the frame's steps are skipped in
 * the sync (their pose cannot have changed).
 *
 * The renderer calls `update` after `scene.animations.update`, so
 * physics-driven bodies win contested node poses. Components created before
 * `init()` resolves (i.e. in a Scene constructor) are queued and flushed in
 * registration order — bodies before colliders — once the world exists.
 */
export class PhysicsSystem implements IPhysicsSystem {
    #backend: IPhysicsBackend = new RapierBackend()
    #ready = false
    #hasStepped = false
    /**
     * colliders/bodies changed since the last world step — rapier's query
     * structures only see them after a step, and a DISABLED system (editor
     * edit mode) never steps, so queries refresh lazily before raycasts
     */
    #queriesDirty = false
    #objectManager?: IObjectManager
    #accumulator = 0
    #gravity: Vec3 = vec3.create(0, -9.81, 0)

    /**
     * Set false to freeze the simulation — `update` becomes a no-op (no
     * stepping, events or pose sync; the accumulator stops too). Editors
     * use this to hold bodies in place while a scene is being edited.
     */
    enabled = true

    #bodies: IRigidBody[] = []
    #colliders: ICollider[] = []
    #pendingBodies: IRigidBody[] = []
    #pendingColliders: ICollider[] = []
    /** body handle → GameObject, for event/raycast resolution */
    #bodyOwners = new Map<TRigidBodyHandle, IGameObject>()
    /**
     * body handle → PER-AXIS LOCAL scale (basis column norms of the node's
     * own matrix) captured at creation — reapplied to the local basis on
     * every pose write-back, so non-uniform editor scaling survives the
     * rigid simulation. Ancestor scale flows in naturally: the write-back
     * multiplies by the parent's uniform world scale after inverting it.
     */
    #bodyLocalScale = new Map<TRigidBodyHandle, [number, number, number]>()
    /** handles known to be asleep at the end of the previous update */
    #sleeping = new Set<TRigidBodyHandle>()
    /** live character-controller backend handles (for dispose teardown) */
    #controllerHandles = new Set<TCharacterControllerHandle>()

    #enterListeners: TPhysicsContactCallback[] = []
    #stayListeners: TPhysicsContactCallback[] = []
    #exitListeners: TPhysicsContactCallback[] = []
    /**
     * touching pairs (min handle → set of max handles) currently between
     * Enter and Exit — the source for Stay and for exit bookkeeping
     */
    #activePairs = new Map<TRigidBodyHandle, Set<TRigidBodyHandle>>()
    /** reused dispatch payload — listeners must copy fields to retain them */
    #scratchEvent = { a: undefined!, b: undefined! } as {
        a: IGameObject
        b: IGameObject
    }

    get gravity() {
        return this.#gravity
    }

    set gravity(value: Vec3) {
        vec3.copy(value, this.#gravity)
        if (this.#ready) {
            this.#backend.setGravity(this.#gravity)
        }
    }

    get colliders(): readonly ICollider[] {
        return this.#colliders
    }

    async init(context?: IPhysicsInitContext) {
        this.#objectManager = context?.objectManager
        await this.#backend.init()
        this.#backend.createWorld(this.#gravity)
        this.#ready = true

        for (const body of this.#pendingBodies) {
            this.#createBody(body)
        }
        this.#pendingBodies.length = 0
        for (const collider of this.#pendingColliders) {
            this.#createCollider(collider)
        }
        this.#pendingColliders.length = 0
    }

    registerBody(body: IRigidBody) {
        this.#bodies.push(body)
        if (this.#ready) {
            this.#createBody(body)
        } else {
            this.#pendingBodies.push(body)
        }
    }

    registerCollider(collider: ICollider) {
        this.#colliders.push(collider)
        if (this.#ready) {
            this.#createCollider(collider)
        } else {
            this.#pendingColliders.push(collider)
        }
    }

    setBodyTranslation(body: IRigidBody, value: Vec3) {
        if (body.handle === undefined) {
            return
        }
        this.#backend.setBodyTranslation(body.handle, value)
    }

    setBodyPose(body: IRigidBody, matrix: Mat4) {
        if (body.handle === undefined) {
            return
        }
        scratchTranslation[0] = matrix[12]!
        scratchTranslation[1] = matrix[13]!
        scratchTranslation[2] = matrix[14]!
        mat4ToQuat(matrix, scratchRotation)
        this.#backend.setBodyPose(
            body.handle,
            scratchTranslation,
            scratchRotation
        )
    }

    isSleeping(body: IRigidBody): boolean {
        return (
            body.handle !== undefined && this.#backend.isSleeping(body.handle)
        )
    }

    /**
     * Detaches a collider from the simulation and destroys its backend
     * object. Safe before init (drops the pending registration) and after
     * the body is gone (no-op on a cleared handle).
     */
    unregisterCollider(collider: ICollider) {
        const pendingIndex = this.#pendingColliders.indexOf(collider)
        if (pendingIndex !== -1) {
            this.#pendingColliders.splice(pendingIndex, 1)
        }
        if (collider.handle !== undefined && this.#ready) {
            this.#backend.destroyCollider(collider.handle)
            this.#queriesDirty = true
        }
        collider.handle = undefined
        const index = this.#colliders.indexOf(collider)
        if (index !== -1) {
            this.#colliders.splice(index, 1)
        }
    }

    /**
     * Swaps a live collider's backend shape (editor dimension tweaks) and
     * marks the query structures dirty so the next raycast sees the new
     * extents. The component updates its own `shape` before calling. Before
     * init this is a no-op — pending colliders are created from the current
     * shape field at flush time.
     */
    reshapeCollider(collider: ICollider, shape: TColliderShape) {
        if (collider.handle !== undefined && this.#ready) {
            // component dims are LOCAL (inspectors show them, gizmos multiply
            // them by the node scale) — the backend carries world-scaled dims,
            // so reshapes bake exactly like creation does
            this.#backend.reshapeCollider(
                collider.handle,
                this.#bakedShape(collider.parent, shape)
            )
            this.#queriesDirty = true
        }
    }

    /**
     * Detaches a body from the simulation: destroys the Collider components
     * on its GameObject first (the backend removes them with the body, but
     * the façade handles and maps must be released per collider), then the
     * backend body. Destroyed bodies emit no Exit events — their pair-table
     * entries are dropped silently. Safe before init (drops the pending
     * registration).
     */
    unregisterBody(body: IRigidBody) {
        for (const collider of body.parent.getComponents(
            EntityTypes.collider
        )) {
            this.unregisterCollider(collider)
        }
        const pendingIndex = this.#pendingBodies.indexOf(body)
        if (pendingIndex !== -1) {
            this.#pendingBodies.splice(pendingIndex, 1)
        }
        const handle = body.handle
        if (handle !== undefined && this.#ready) {
            this.#backend.destroyBody(handle)
            this.#queriesDirty = true
            this.#bodyOwners.delete(handle)
            this.#bodyLocalScale.delete(handle)
            this.#sleeping.delete(handle)
            for (const [key, set] of this.#activePairs) {
                if (key === handle) {
                    this.#activePairs.delete(key)
                } else if (set.delete(handle) && set.size === 0) {
                    this.#activePairs.delete(key)
                }
            }
        }
        body.handle = undefined
        const index = this.#bodies.indexOf(body)
        if (index !== -1) {
            this.#bodies.splice(index, 1)
        }
    }

    /**
     * Detaches a character controller and destroys its backend object.
     * The controller is NOT a component — GameObject teardown does not pick
     * it up automatically; `dispose` destroys any that remain.
     */
    unregisterCharacterController(controller: ICharacterController) {
        const handle = controller.handle
        if (handle === undefined) {
            return
        }
        if (this.#ready) {
            this.#backend.destroyCharacterController(handle)
        }
        this.#controllerHandles.delete(handle)
        controller.handle = undefined
    }

    /**
     * Scene teardown: unregisters every collider and body, destroys the
     * remaining character controllers, drops all event bookkeeping and
     * destroys the backend world. `init()` can recreate it.
     */
    dispose() {
        for (const collider of [...this.#colliders]) {
            this.unregisterCollider(collider)
        }
        for (const body of [...this.#bodies]) {
            this.unregisterBody(body)
        }
        if (this.#ready) {
            for (const handle of this.#controllerHandles) {
                this.#backend.destroyCharacterController(handle)
            }
        }
        this.#controllerHandles.clear()
        this.#pendingColliders.length = 0
        this.#pendingBodies.length = 0
        this.#activePairs.clear()
        this.#accumulator = 0
        this.#hasStepped = false
        if (this.#ready) {
            this.#backend.destroyWorld()
            this.#ready = false
        }
    }

    onCollisionEnter(callback: TPhysicsContactCallback) {
        return subscribe(this.#enterListeners, callback)
    }

    onCollisionStay(callback: TPhysicsContactCallback) {
        return subscribe(this.#stayListeners, callback)
    }

    onCollisionExit(callback: TPhysicsContactCallback) {
        return subscribe(this.#exitListeners, callback)
    }

    raycast(
        origin: Vec3,
        direction: Vec3,
        maxDistance: number,
        options?: IRaycastOptions
    ): IRaycastHit | undefined {
        if (!this.#ready) {
            return undefined
        }
        this.#ensureStepped()
        const hit = this.#backend.castRay(
            origin,
            direction,
            maxDistance,
            packCollisionLayers(options?.layers ?? DEFAULT_COLLISION_LAYERS),
            options?.solid ?? true
        )
        if (!hit) {
            return undefined
        }
        const gameObject = this.#bodyOwners.get(hit.body)
        if (!gameObject) {
            return undefined
        }
        return {
            gameObject,
            toi: hit.toi,
            point: vec3.add(origin, vec3.scale(direction, hit.toi)),
            normal: vec3.create(hit.normal[0]!, hit.normal[1]!, hit.normal[2]!),
        }
    }

    createCharacterController(
        options?: ICharacterControllerOptions
    ): TCharacterControllerHandle {
        if (!this.#ready) {
            throw new Error(
                'Wheezy physics: character controllers need the physics world — create them after scene.init() resolved'
            )
        }
        const handle = this.#backend.createCharacterController(options ?? {})
        this.#controllerHandles.add(handle)
        return handle
    }

    moveCharacter(
        controller: ICharacterController,
        desiredTranslation: Vec3
    ): boolean {
        const { body, collider, handle } = controller
        if (
            handle === undefined ||
            body.handle === undefined ||
            collider.handle === undefined
        ) {
            return false
        }
        this.#ensureStepped()
        const grounded = this.#backend.computeCharacterMovement(
            handle,
            collider.handle,
            desiredTranslation,
            scratchMovement
        )
        // apply as the kinematic target for the next step: the swept
        // translation on top of the body's simulated pose, with the rotation
        // the GameObject's Transform currently shows (mouse look writes it in
        // onRender, before this runs) — the pose sync writes both back, so
        // the character's facing survives the physics → Transform round trip
        this.#backend.readBodyPose(
            body.handle,
            scratchTranslation,
            scratchRotation
        )
        scratchTranslation[0] = scratchTranslation[0]! + scratchMovement[0]!
        scratchTranslation[1] = scratchTranslation[1]! + scratchMovement[1]!
        scratchTranslation[2] = scratchTranslation[2]! + scratchMovement[2]!
        mat4ToQuat(body.parent.transform.matrix, scratchRotation)
        this.#backend.setBodyPose(
            body.handle,
            scratchTranslation,
            scratchRotation
        )
        return grounded
    }

    /** dt in engine units (frameDelta / 100), converted to seconds here */
    update(dt: number) {
        if (!this.#ready || !this.enabled || this.#bodies.length === 0) {
            return
        }

        this.#accumulator += dt * DT_TO_SECONDS
        let steps = 0
        while (
            this.#accumulator >= FIXED_STEP_SECONDS &&
            steps < MAX_SUBSTEPS_PER_FRAME
        ) {
            this.#backend.step(FIXED_STEP_SECONDS)
            this.#accumulator -= FIXED_STEP_SECONDS
            steps++
        }
        if (steps > 0) {
            this.#hasStepped = true
            this.#queriesDirty = false
        }
        if (steps === 0) {
            // includes the first frame's dt = 0 — nothing moved; events and
            // Stay notifications wait for the next stepped frame
            return
        }
        if (steps === MAX_SUBSTEPS_PER_FRAME) {
            // drop the backlog rather than spiral: the world is too far behind
            // for catch-up to be meaningful (tab switch, breakpoint, stall)
            this.#accumulator = 0
        }

        this.#dispatchContactEvents()

        for (const body of this.#bodies) {
            const handle = body.handle
            if (handle === undefined || body.bodyType === 'static') {
                continue
            }
            const sleeping = this.#backend.isSleeping(handle)
            if (sleeping && this.#sleeping.has(handle)) {
                // asleep since before this frame's steps — the pose cannot
                // have changed, skip the WASM read and the matrix write
                continue
            }
            if (sleeping) {
                this.#sleeping.add(handle)
            } else {
                this.#sleeping.delete(handle)
            }
            this.#backend.readBodyPose(
                handle,
                scratchTranslation,
                scratchRotation
            )
            quatToMat4(scratchRotation, scratchTranslation, scratchWorldMatrix)
            const localScale = this.#bodyLocalScale.get(handle)
            if (this.#objectManager) {
                // world pose → local: inverse(parentWorld) × worldPose.
                // Parents of a body that are themselves bodies must be
                // synced first — registration order guarantees this when
                // builders register parents before children
                this.#objectManager.resolveParentWorldMatrix(
                    body.parent,
                    scratchParentWorld
                )
                mat4.inverse(scratchParentWorld, scratchInverseParentWorld)
                mat4.multiply(
                    scratchInverseParentWorld,
                    scratchWorldMatrix,
                    scratchLocal
                )
                // the inverse strips the parent's scale and the simulated
                // basis is unit — re-apply (parent uniform scale × per-axis
                // local scale) so scaled ancestors (skinning palettes need
                // the norms) and the node's own scaling survive the rigid
                // write-back
                this.#applyBodyScale(
                    scratchLocal,
                    scratchParentWorld,
                    localScale
                )
                mat4.copy(scratchLocal, body.parent.transform.matrix)
            } else {
                this.#applyBodyScale(scratchWorldMatrix, null, localScale)
                mat4.copy(scratchWorldMatrix, body.parent.transform.matrix)
            }
        }
    }

    /**
     * multiplies each basis column by parentUniformScale × localScale[axis].
     * The parent contribution uses the uniform ∛det approximation (a
     * non-uniformly scaled AND rotated parent is inherently shear-ambiguous);
     * the body's own per-axis scale is kept exactly.
     */
    #applyBodyScale(
        matrix: Mat4,
        parentWorld: Mat4 | null,
        localScale?: [number, number, number]
    ) {
        if (!localScale) {
            return
        }
        let parentScale = 1
        if (parentWorld) {
            const det = mat4.determinant(parentWorld)
            if (Number.isFinite(det) && det > 1e-12) {
                parentScale = Math.cbrt(det)
            }
        }
        for (let i = 0; i < 3; i++) {
            const s = parentScale * localScale[i]!
            matrix[i]! *= s
            matrix[4 + i]! *= s
            matrix[8 + i]! *= s
        }
    }

    /**
     * Rapier's query structures (broadphase/QBVH) are only populated by
     * world.step — a character sweep or raycast issued before the very first
     * step finds NO obstacles and passes through everything. Runs one warm-up
     * step lazily so queries are meaningful from the first frame. Colliders
     * created/destroyed LATER are equally invisible until the next step, and
     * a disabled system (editor edit mode) never steps — those changes mark
     * `#queriesDirty` and are flushed here with a non-simulating refresh.
     */
    #ensureStepped() {
        if (!this.#hasStepped) {
            this.#hasStepped = true
            this.#queriesDirty = false
            this.#backend.step(FIXED_STEP_SECONDS)
            return
        }
        if (this.#queriesDirty) {
            this.#queriesDirty = false
            this.#backend.refreshQueries()
        }
    }

    #dispatchContactEvents() {
        this.#backend.drainContactEvents((bodyA, bodyB, started) => {
            const lo = bodyA < bodyB ? bodyA : bodyB
            const hi = bodyA < bodyB ? bodyB : bodyA
            let partners = this.#activePairs.get(lo)
            if (started) {
                if (!partners) {
                    partners = new Set()
                    this.#activePairs.set(lo, partners)
                }
                if (!partners.has(hi)) {
                    partners.add(hi)
                    this.#emit(this.#enterListeners, lo, hi)
                }
            } else if (partners?.has(hi)) {
                partners.delete(hi)
                if (partners.size === 0) {
                    this.#activePairs.delete(lo)
                }
                this.#emit(this.#exitListeners, lo, hi)
            }
        })

        // Stay: every pair still touching after Enter/Exit bookkeeping
        if (this.#stayListeners.length > 0) {
            for (const [lo, partners] of this.#activePairs) {
                for (const hi of partners) {
                    this.#emit(this.#stayListeners, lo, hi)
                }
            }
        }
    }

    #emit(
        listeners: TPhysicsContactCallback[],
        handleA: TRigidBodyHandle,
        handleB: TRigidBodyHandle
    ) {
        if (listeners.length === 0) {
            return
        }
        const a = this.#bodyOwners.get(handleA)
        const b = this.#bodyOwners.get(handleB)
        if (!a || !b) {
            return
        }
        this.#scratchEvent.a = a
        this.#scratchEvent.b = b
        for (const listener of listeners) {
            listener(this.#scratchEvent)
        }
    }

    #createBody(body: IRigidBody) {
        // bodies simulate in WORLD space: with an objectManager the initial
        // pose is the scene-tree world matrix (ancestors × own), otherwise the
        // raw local matrix (identity-parent assumption)
        const matrix = this.#objectManager
            ? this.#objectManager.resolveWorldMatrix(
                  body.parent,
                  scratchWorldMatrix
              )
            : body.parent.transform.matrix
        scratchTranslation[0] = matrix[12]!
        scratchTranslation[1] = matrix[13]!
        scratchTranslation[2] = matrix[14]!
        mat4ToQuat(matrix, scratchRotation)
        body.handle = this.#backend.createBody({
            type: body.bodyType,
            translation: scratchTranslation,
            rotation: scratchRotation,
        })
        this.#queriesDirty = true
        this.#bodyOwners.set(body.handle, body.parent)
        // per-axis LOCAL scale (basis column norms of the node's own matrix)
        // — re-applied on every pose write-back; ancestor scale is supplied
        // by the parent's world matrix at write-back time
        const local = body.parent.transform.matrix
        this.#bodyLocalScale.set(body.handle, [
            Math.hypot(local[0]!, local[1]!, local[2]!) || 1,
            Math.hypot(local[4]!, local[5]!, local[6]!) || 1,
            Math.hypot(local[8]!, local[9]!, local[10]!) || 1,
        ])
    }

    #createCollider(collider: ICollider) {
        const body = collider.parent.getComponent(EntityTypes.rigidBody)
        if (!body || body.handle === undefined) {
            throw new Error(
                'Wheezy physics: Collider has no registered RigidBody on its GameObject'
            )
        }
        // rapier colliders do NOT inherit the body's transform scale — bake
        // the node's world scale into the shape dimensions (and the offset)
        // so collision matches the scaled visuals (Unity-like). Per-axis
        // world norms are exact for scale-only or rotation-only ancestry and
        // an approximation when both mix. Component `shape` stays in LOCAL
        // dims (what inspectors show and gizmos render × node scale).
        const s = this.#nodeWorldScale(collider.parent, scratchScale)
        const scaled =
            Math.abs(s[0] - 1) > 1e-6 ||
            Math.abs(s[1] - 1) > 1e-6 ||
            Math.abs(s[2] - 1) > 1e-6
        collider.handle = this.#backend.createCollider(body.handle, {
            shape: scaled
                ? scaleColliderShape(collider.shape, s[0], s[1], s[2])
                : collider.shape,
            offset: scaled
                ? vec3.create(
                      collider.offset[0]! * s[0],
                      collider.offset[1]! * s[1],
                      collider.offset[2]! * s[2]
                  )
                : collider.offset,
            collisionGroups: packCollisionLayers(collider.layers),
            density: collider.density,
        })
        this.#queriesDirty = true
    }

    /** per-axis world scale of a node (basis column norms); identity without an objectManager */
    #nodeWorldScale(
        gameObject: IGameObject,
        out: [number, number, number]
    ): [number, number, number] {
        const world = this.#objectManager
            ? this.#objectManager.resolveWorldMatrix(
                  gameObject,
                  scratchWorldMatrix
              )
            : gameObject.transform.matrix
        out[0] = Math.hypot(world[0]!, world[1]!, world[2]!) || 1
        out[1] = Math.hypot(world[4]!, world[5]!, world[6]!) || 1
        out[2] = Math.hypot(world[8]!, world[9]!, world[10]!) || 1
        return out
    }

    /** shape with the node's world scale baked in (passthrough at scale 1) */
    #bakedShape(
        gameObject: IGameObject,
        shape: TColliderShape
    ): TColliderShape {
        const s = this.#nodeWorldScale(gameObject, scratchScale)
        if (
            Math.abs(s[0] - 1) < 1e-6 &&
            Math.abs(s[1] - 1) < 1e-6 &&
            Math.abs(s[2] - 1) < 1e-6
        ) {
            return shape
        }
        return scaleColliderShape(shape, s[0], s[1], s[2])
    }
}

/** bakes a per-axis scale into a COPY of a collider shape (primitives only; hull/trimesh point clouds are left unscaled) */
function scaleColliderShape(
    shape: TColliderShape,
    sx: number,
    sy: number,
    sz: number
): TColliderShape {
    switch (shape.type) {
        case 'box':
            return {
                type: 'box',
                halfExtents: vec3.create(
                    shape.halfExtents[0]! * sx,
                    shape.halfExtents[1]! * sy,
                    shape.halfExtents[2]! * sz
                ),
            }
        case 'sphere':
            return {
                type: 'sphere',
                radius: shape.radius * Math.max(sx, sy, sz),
            }
        case 'capsule':
            return {
                type: 'capsule',
                halfHeight: shape.halfHeight * sy,
                radius: shape.radius * Math.max(sx, sz),
            }
        case 'cylinder':
            return {
                type: 'cylinder',
                halfHeight: shape.halfHeight * sy,
                radius: shape.radius * Math.max(sx, sz),
            }
        default:
            return shape
    }
}

function subscribe(
    listeners: TPhysicsContactCallback[],
    callback: TPhysicsContactCallback
): () => void {
    listeners.push(callback)
    return () => {
        const index = listeners.indexOf(callback)
        if (index !== -1) {
            listeners.splice(index, 1)
        }
    }
}
