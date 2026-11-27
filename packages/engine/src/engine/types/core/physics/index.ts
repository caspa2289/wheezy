import { type Mat4, type Vec3 } from 'wgpu-matrix'
import { type IComponent } from '../Component'
import { EntityTypes } from '../Entity'
import { type IGameObject } from '../GameObject'
import { type IObjectManager } from '../ObjectManager'

export type TRigidBodyHandle = number
export type TColliderHandle = number
export type TCharacterControllerHandle = number

export type TBodyType = 'dynamic' | 'kinematic' | 'static'

/** Collider shape descriptors */
export type TColliderShape =
    | { type: 'box'; halfExtents: Vec3 }
    | { type: 'sphere'; radius: number }
    /** Y axis */
    | { type: 'capsule'; halfHeight: number; radius: number }
    /** Y axis */
    | { type: 'cylinder'; halfHeight: number; radius: number }
    /** flat xyz point cloud — the hull is computed by the backend */
    | { type: 'convexHull'; points: Float32Array }
    /** triangle soup for static geometry (vertices flat xyz, indices flat triples) */
    | { type: 'trimesh'; vertices: Float32Array; indices: Uint32Array }

/**
 * Rapier-standard layer semantics: `membership` is the set of layers this
 * object belongs to, `filter` the set of layers it collides with — two
 * colliders interact when each one's filter accepts the other's membership.
 * Both are 16-bit masks; see CollisionLayers for packing and named presets.
 */
export interface ICollisionLayerMask {
    membership: number
    filter: number
}

export interface IRigidBodyProps {
    /** default 'dynamic' */
    type?: TBodyType
}

export interface IRigidBody extends IComponent<EntityTypes.rigidBody> {
    readonly bodyType: TBodyType
    /** internal: backend handle, undefined until the physics world exists */
    handle?: TRigidBodyHandle
    /** true while the backend has the body asleep (settled, not simulated) */
    readonly sleeping: boolean
    /** teleports the body, keeping its rotation; effective from the next step */
    setTranslation: (value: Vec3) => void
    /** teleports the body to a full pose (rotation + translation) */
    setPose: (matrix: Mat4) => void
}

export interface IColliderProps {
    shape: TColliderShape
    /** local-space offset from the body origin, default zero */
    offset?: Vec3
    /** default: member of every layer, collides with every layer */
    layers?: ICollisionLayerMask
    /** collider density (mass = volume × density); backend default when omitted */
    density?: number
}

export interface ICollider extends IComponent<EntityTypes.collider> {
    readonly shape: TColliderShape
    readonly offset: Vec3
    readonly layers: ICollisionLayerMask
    readonly density?: number
    /** bumped by `reshape` — lets gizmos/caches detect dimension changes */
    readonly shapeVersion: number
    /** swaps the shape of a LIVE collider (editor dimension tweaks) */
    reshape: (shape: TColliderShape) => void
    /** internal: backend handle, undefined until the physics world exists */
    handle?: TColliderHandle
}

/**
 * Contact-event payload. The event object is REUSED across dispatches —
 * copy the fields out if a listener keeps it.
 */
export interface IPhysicsContactEvent {
    a: IGameObject
    b: IGameObject
}

export type TPhysicsContactCallback = (event: IPhysicsContactEvent) => void

export interface IRaycastOptions {
    /**
     * The ray's layer mask, matched against colliders like a collider's own
     * mask (ray filter vs collider membership and vice versa); default all/all.
     */
    layers?: ICollisionLayerMask
    /** treat shape interiors as solid (origin inside a shape hits at toi 0); default true */
    solid?: boolean
}

export interface IRaycastHit {
    gameObject: IGameObject
    /** distance along the ray direction (which must be unit length) */
    toi: number
    /** world-space hit point: origin + direction × toi */
    point: Vec3
    /** world-space surface normal at the hit */
    normal: Vec3
}

/** tuning for the kinematic character controller (all optional) */
export interface ICharacterControllerOptions {
    /** small gap kept between the character and its surroundings; default 0.01 */
    offset?: number
    /** step automatically over obstacles up to `maxHeight` when `minWidth` of free space follows */
    autostep?: { maxHeight: number; minWidth: number; includeDynamic?: boolean }
    /** max floor slope (radians from up) the character climbs; backend default */
    maxSlopeClimbAngle?: number
    /** floor slope (radians from up) at which the character starts sliding down */
    minSlopeSlideAngle?: number
    /** snap the character to the ground within this distance */
    snapToGround?: number
    /** push dynamic bodies out of the way instead of being blocked by them */
    applyImpulsesToDynamicBodies?: boolean
}

export interface IPhysicsInitContext {
    /** scene-tree resolver for world-pose composition; optional */
    objectManager?: IObjectManager
}

/**
 * Kinematic character movement (root-body mode): a controller bound to a
 * kinematic RigidBody + Collider on one GameObject. `move` sweeps the desired
 * translation against obstacles (sliding along them), applies the result to
 * the body and reports whether the character ended up grounded.
 */
export interface ICharacterController {
    readonly body: IRigidBody
    readonly collider: ICollider
    /** result of the last `move` */
    readonly grounded: boolean
    /** internal: backend handle, undefined until created */
    handle?: TCharacterControllerHandle
    move: (desiredTranslation: Vec3) => boolean
    /**
     * destroys the backend controller (the body/collider components are not
     * touched — `Scene.destroyGameObject` handles those, `PhysicsSystem.
     * dispose` destroys any remaining controllers)
     */
    destroy: () => void
}

export interface IPhysicsSystem {
    /** world gravity, meters/s² — default (0, −9.81, 0) */
    gravity: Vec3
    /**
     * internal: awaited by Scene.init; creates the backend world. The
     * objectManager enables world-pose composition for bodies parented
     * below non-identity transforms (without it bodies are local-space).
     */
    init: (context?: IPhysicsInitContext) => Promise<void>
    /** internal: called once per frame by the renderer, dt in engine units */
    update: (dt: number) => void
    /** internal: called by RigidBody/Collider components on construction */
    registerBody: (body: IRigidBody) => void
    registerCollider: (collider: ICollider) => void
    /** internal: every registered collider — read by PhysicsGizmo */
    readonly colliders: readonly ICollider[]
    /** teleport bridge used by RigidBody.setTranslation/setPose */
    setBodyTranslation: (body: IRigidBody, value: Vec3) => void
    setBodyPose: (body: IRigidBody, matrix: Mat4) => void
    /** internal: backing for RigidBody.sleeping */
    isSleeping: (body: IRigidBody) => boolean
    /**
     * set false to freeze the simulation — `update` becomes a no-op (no
     * stepping, events or pose sync). Editors use this to hold bodies in
     * place while a scene is being edited.
     */
    enabled: boolean
    /**
     * detaches a body (and the Collider components on its GameObject) from
     * the simulation and destroys the backend objects; destroyed bodies
     * emit no Exit events
     */
    unregisterBody: (body: IRigidBody) => void
    /** detaches a collider and destroys its backend object */
    unregisterCollider: (collider: ICollider) => void
    /**
     * swaps a live collider's backend shape (dimension edits) and marks the
     * query structures dirty — backing for `Collider.reshape`
     */
    reshapeCollider: (collider: ICollider, shape: TColliderShape) => void
    /**
     * detaches a character controller and destroys its backend object —
     * controllers are not components, so GameObject teardown does not pick
     * them up automatically (`dispose` destroys any that remain)
     */
    unregisterCharacterController: (controller: ICharacterController) => void
    /** scene teardown: unregisters everything and destroys the backend world */
    dispose: () => void
    /**
     * Contact listeners, fired once per frame after the last substep in
     * deterministic drain order. `Stay` fires for every pair still touching
     * on stepped frames. Returns an unsubscribe function.
     */
    onCollisionEnter: (callback: TPhysicsContactCallback) => () => void
    onCollisionStay: (callback: TPhysicsContactCallback) => () => void
    onCollisionExit: (callback: TPhysicsContactCallback) => () => void
    /**
     * Closest-hit raycast; `direction` must be unit length (toi and point
     * are in world units along it). Undefined on a miss or before init.
     */
    raycast: (
        origin: Vec3,
        direction: Vec3,
        maxDistance: number,
        options?: IRaycastOptions
    ) => IRaycastHit | undefined
    /** internal: backing for the CharacterController façade — requires init() */
    createCharacterController: (
        options?: ICharacterControllerOptions
    ) => TCharacterControllerHandle
    /**
     * internal: sweeps `desired` for the controller's collider, applies the
     * resulting pose (plus the GameObject's current rotation) to its
     * kinematic body and returns the grounded flag
     */
    moveCharacter: (
        controller: ICharacterController,
        desiredTranslation: Vec3
    ) => boolean
}

// --- backend contract (internal) ---
// Handles are plain numbers; backends own the lifecycle of the underlying
// library objects. No backend types may cross this boundary.

export interface IBackendBodyDesc {
    type: TBodyType
    translation: Vec3
    /** quaternion, xyzw order */
    rotation: number[]
}

export interface IBackendColliderDesc {
    shape: TColliderShape
    offset: Vec3
    /** packed Rapier collision groups: membership << 16 | filter */
    collisionGroups: number
    /** collider density (mass = volume × density); backend default when undefined */
    density?: number
}

export interface IBackendRayHit {
    body: TRigidBodyHandle
    toi: number
    /** xyz surface normal */
    normal: number[]
}

export interface IPhysicsBackend {
    /** loads the WASM module (idempotent) */
    init: () => Promise<void>
    createWorld: (gravity: Vec3) => void
    destroyWorld: () => void
    setGravity: (gravity: Vec3) => void
    createBody: (desc: IBackendBodyDesc) => TRigidBodyHandle
    destroyBody: (handle: TRigidBodyHandle) => void
    createCollider: (
        body: TRigidBodyHandle,
        desc: IBackendColliderDesc
    ) => TColliderHandle
    destroyCollider: (handle: TColliderHandle) => void
    /** replaces a live collider's backend shape (dimension edits) */
    reshapeCollider: (handle: TColliderHandle, shape: TColliderShape) => void
    /** advances the world by exactly dtSeconds */
    step: (dtSeconds: number) => void
    /**
     * refreshes the broad-phase query structures without simulating (an
     * infinitesimal internal step, no contact events) — needed after
     * colliders are created/destroyed while the system is disabled (editor
     * edit mode never steps), or raycasts keep querying stale structures
     */
    refreshQueries: () => void
    /**
     * drains contact events accumulated since the last drain/step, in
     * emission order; `started` is true for begin, false for end
     */
    drainContactEvents: (
        callback: (
            bodyA: TRigidBodyHandle,
            bodyB: TRigidBodyHandle,
            started: boolean
        ) => void
    ) => void
    /** closest-hit ray cast; collisionGroups is the packed layer mask */
    castRay: (
        origin: Vec3,
        direction: Vec3,
        maxToi: number,
        collisionGroups: number,
        solid: boolean
    ) => IBackendRayHit | undefined
    isSleeping: (handle: TRigidBodyHandle) => boolean
    createCharacterController: (
        options: ICharacterControllerOptions
    ) => TCharacterControllerHandle
    destroyCharacterController: (handle: TCharacterControllerHandle) => void
    /**
     * sweeps the collider along `desiredTranslation`; writes the allowed
     * movement into `outMovement` and returns whether it ended grounded
     */
    computeCharacterMovement: (
        controller: TCharacterControllerHandle,
        collider: TColliderHandle,
        desiredTranslation: Vec3,
        outMovement: Vec3
    ) => boolean
    /** writes the body's world pose; outRotation is a quaternion, xyzw */
    readBodyPose: (
        handle: TRigidBodyHandle,
        outTranslation: Vec3,
        outRotation: number[]
    ) => void
    /** teleports a body (kinematic bodies take the pose on the next step) */
    setBodyPose: (
        handle: TRigidBodyHandle,
        translation: Vec3,
        rotation: number[]
    ) => void
    /** teleports a body, keeping its rotation */
    setBodyTranslation: (handle: TRigidBodyHandle, translation: Vec3) => void
}
