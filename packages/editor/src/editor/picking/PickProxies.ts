import {
    Collider,
    EntityTypes,
    GameObject,
    type IGameObject,
    type IMesh,
    type IScene,
    type ISkin,
    PerspectiveCamera,
    PhysicsLayer,
    RigidBody,
    Transform,
} from '@wheezy/engine'
import { type ILightSourceV2 } from '@wheezy/engine/src/engine/core/lights/LightSourceV2'
import { mat4, type Mat4, vec3, type Vec3 } from 'wgpu-matrix'
import { type DocumentBindings } from '../../runtime'

/**
 * Pick proxies: the physics-raycast picking bridge. Raycasts only hit
 * colliders, so every selectable document node gets an invisible STATIC box
 * body sized to its world AABB on the reserved `PhysicsLayer.EDITOR` bit
 * (membership AND filter = EDITOR only): editor picks never hit game
 * colliders and game raycasts never hit proxies. Proxies live under the
 * `__editor` subtree (never serialized) and are recreated whenever a node's
 * bounds-relevant state changes.
 */

export const EDITOR_PICK_LAYERS = {
    membership: PhysicsLayer.EDITOR,
    filter: PhysicsLayer.EDITOR,
}

/**
 * Priority pick layer for gizmo-anchored proxies (meshless light nodes):
 * the Picker raycasts GIZMO before EDITOR so a visible gizmo wins against
 * scene geometry it overlaps (the directional gizmo sits at the world
 * origin, potentially inside a model's proxy).
 */
export const GIZMO_PICK_LAYERS = {
    membership: PhysicsLayer.GIZMO,
    filter: PhysicsLayer.GIZMO,
}

/**
 * The inverse of the two tooling layers: every gameplay collider, none of the
 * editor's own proxies. Decal painting raycasts this first because real
 * colliders return the true surface normal (a sphere's, a capsule's), while
 * pick proxies are always boxes — then falls back to proxies for nodes that
 * have no collider of their own.
 */
export const GAME_PICK_LAYERS = {
    membership: PhysicsLayer.ALL,
    filter: PhysicsLayer.ALL & ~PhysicsLayer.EDITOR & ~PhysicsLayer.GIZMO,
}

/** half-size of the icon box for meshless nodes (lights, cameras, empties) */
const ICON_HALF = 0.125
/** proxies never degenerate below this half-extent per axis */
const MIN_HALF = 0.025

export interface IAabb {
    min: Vec3
    max: Vec3
}

const scratchWorld = mat4.identity() as Mat4
const scratchGizmoWorld = mat4.identity() as Mat4
const scratchCorner = vec3.create()
const scratchJointWorld = mat4.identity() as Mat4
const scratchPalette = mat4.identity() as Mat4
const scratchBlended = vec3.create()

function expandPoint(aabb: IAabb, point: Vec3) {
    aabb.min[0] = Math.min(aabb.min[0]!, point[0]!)
    aabb.min[1] = Math.min(aabb.min[1]!, point[1]!)
    aabb.min[2] = Math.min(aabb.min[2]!, point[2]!)
    aabb.max[0] = Math.max(aabb.max[0]!, point[0]!)
    aabb.max[1] = Math.max(aabb.max[1]!, point[1]!)
    aabb.max[2] = Math.max(aabb.max[2]!, point[2]!)
}

/** expands the AABB by the 8 world-space corners of a local box */
function expandLocalBox(
    scene: IScene,
    gameObject: IGameObject,
    aabb: IAabb,
    center: Vec3,
    half: Vec3
) {
    scene.objectManager.resolveWorldMatrix(gameObject, scratchWorld)
    expandBoxThroughMatrix(aabb, center, half, scratchWorld)
}

function expandBoxThroughMatrix(
    aabb: IAabb,
    center: Vec3,
    half: Vec3,
    matrix: Mat4
) {
    for (let i = 0; i < 8; i++) {
        scratchCorner[0] = center[0]! + ((i & 1) === 0 ? -half[0]! : half[0]!)
        scratchCorner[1] = center[1]! + ((i & 2) === 0 ? -half[1]! : half[1]!)
        scratchCorner[2] = center[2]! + ((i & 4) === 0 ? -half[2]! : half[2]!)
        vec3.transformMat4(scratchCorner, matrix, scratchCorner)
        expandPoint(aabb, scratchCorner)
    }
}

/** collider shape extents in body-local space (center + half extents) */
function colliderLocalBox(
    gameObject: IGameObject
): Array<{ center: Vec3; half: Vec3 }> {
    const boxes: Array<{ center: Vec3; half: Vec3 }> = []
    for (const collider of gameObject.getComponents(EntityTypes.collider)) {
        const offset = collider.offset
        switch (collider.shape.type) {
            case 'box':
                boxes.push({
                    center: vec3.clone(offset),
                    half: vec3.clone(collider.shape.halfExtents),
                })
                break
            case 'sphere':
                boxes.push({
                    center: vec3.clone(offset),
                    half: vec3.create(
                        collider.shape.radius,
                        collider.shape.radius,
                        collider.shape.radius
                    ),
                })
                break
            case 'capsule':
            case 'cylinder':
                boxes.push({
                    center: vec3.clone(offset),
                    half: vec3.create(
                        collider.shape.radius,
                        collider.shape.halfHeight + collider.shape.radius,
                        collider.shape.radius
                    ),
                })
                break
            case 'convexHull':
            case 'trimesh': {
                const points =
                    collider.shape.type === 'convexHull'
                        ? collider.shape.points
                        : collider.shape.vertices
                const min = vec3.create(Infinity, Infinity, Infinity)
                const max = vec3.create(-Infinity, -Infinity, -Infinity)
                for (let i = 0; i < points.length; i += 3) {
                    min[0] = Math.min(min[0]!, points[i]!)
                    min[1] = Math.min(min[1]!, points[i + 1]!)
                    min[2] = Math.min(min[2]!, points[i + 2]!)
                    max[0] = Math.max(max[0]!, points[i]!)
                    max[1] = Math.max(max[1]!, points[i + 1]!)
                    max[2] = Math.max(max[2]!, points[i + 2]!)
                }
                if (points.length >= 3) {
                    boxes.push({
                        center: vec3.add(min, max, vec3.create()),
                        half: vec3.sub(max, min, vec3.create()),
                    })
                    const box = boxes[boxes.length - 1]!
                    vec3.scale(box.center, 0.5, box.center)
                    vec3.scale(box.half, 0.5, box.half)
                    vec3.add(box.center, offset, box.center)
                }
                break
            }
        }
    }
    return boxes
}

/**
 * Joint indices some vertex of the mesh is actually weighted to (JOINTS_0
 * accessor). Motion-root/effect joints no vertex references must NOT widen
 * the bounds: their palette entries are never sampled by the GPU, and their
 * inverse-bind matrices can sit in a different space than the mesh data
 * (Shrek.glb's `_rootJoint` alone would blow the box up 100×). Null when the
 * indices are unavailable — callers fall back to all joints (conservative).
 */
function collectWeightedJoints(scene: IScene, mesh: IMesh): Set<number> | null {
    const accessor = mesh.joints
    if (!accessor) {
        return null
    }
    const buffer = scene.bufferStorage.buffers.get(accessor.bufferId)
    if (!buffer) {
        return null
    }
    const componentSize =
        accessor.componentType === 5121
            ? 1
            : accessor.componentType === 5123
              ? 2
              : accessor.componentType === 5125
                ? 4
                : 0
    if (componentSize === 0) {
        return null
    }
    const view = new DataView(buffer)
    const used = new Set<number>()
    const stride = accessor.byteStride || componentSize * 4
    const base = accessor.byteOffset ?? 0
    for (let v = 0; v < accessor.count; v++) {
        for (let c = 0; c < 4; c++) {
            const offset = base + v * stride + c * componentSize
            if (offset + componentSize > buffer.byteLength) {
                return used.size > 0 ? used : null
            }
            used.add(
                componentSize === 1
                    ? view.getUint8(offset)
                    : componentSize === 2
                      ? view.getUint16(offset, true)
                      : view.getUint32(offset, true)
            )
        }
    }
    return used
}

/**
 * Exact bind-pose AABB of a skinned mesh: the GPU's linear-blend skinning
 * reproduced on the CPU (blended = Σ wₖ · palette[jₖ] · position, palette =
 * jointWorld × inverseBind). Edit mode freezes animation, so the bind pose IS
 * what's on screen and this hugs the rendered silhouette — the per-joint box
 * union is only a fallback (conservative but arbitrarily fat: every joint
 * drags the whole-mesh box around). Returns false when the attribute buffers
 * are unavailable. glTF defaults when accessors are absent: joint 0, weight 1.
 */
function addSkinnedBoundsExact(
    scene: IScene,
    mesh: IMesh,
    skin: ISkin,
    aabb: IAabb
): boolean {
    const positions = mesh.positions
    const posBuffer = scene.bufferStorage.buffers.get(positions.bufferId)
    if (!posBuffer) {
        return false
    }
    const jointsAccessor = mesh.joints
    const weightsAccessor = mesh.weights
    const jointsBuffer = jointsAccessor
        ? scene.bufferStorage.buffers.get(jointsAccessor.bufferId)
        : undefined
    const weightsBuffer = weightsAccessor
        ? scene.bufferStorage.buffers.get(weightsAccessor.bufferId)
        : undefined
    if (
        (jointsAccessor && !jointsBuffer) ||
        (weightsAccessor && !weightsBuffer)
    ) {
        return false
    }

    const palettes: Array<Float32Array | null> = []
    for (let j = 0; j < skin.jointCount; j++) {
        const joint = skin.joints[j]
        if (!joint) {
            palettes.push(null)
            continue
        }
        scene.objectManager.resolveWorldMatrix(joint, scratchJointWorld)
        const palette = new Float32Array(16)
        mat4.multiply(
            scratchJointWorld,
            skin.inverseBindMatrices.subarray(j * 16, (j + 1) * 16) as Mat4,
            palette as Mat4
        )
        palettes.push(palette)
    }

    const posView = new DataView(posBuffer)
    const posStride = positions.byteStride || 12
    const posBase = positions.byteOffset ?? 0

    // JOINTS_0: u8/u16/u32 per spec; WEIGHTS_0: normalized u8/u16 or f32
    const jointType = jointsAccessor?.componentType ?? 0
    const jointSize =
        jointType === 5121
            ? 1
            : jointType === 5123
              ? 2
              : jointType === 5125
                ? 4
                : 0
    const jointView =
        jointSize > 0 && jointsBuffer ? new DataView(jointsBuffer) : null
    const jointStride = jointsAccessor?.byteStride || jointSize * 4
    const jointBase = jointsAccessor?.byteOffset ?? 0

    const weightType = weightsAccessor?.componentType ?? 0
    const weightSize =
        weightType === 5121
            ? 1
            : weightType === 5123
              ? 2
              : weightType === 5126
                ? 4
                : 0
    const weightView =
        weightSize > 0 && weightsBuffer ? new DataView(weightsBuffer) : null
    const weightStride = weightsAccessor?.byteStride || weightSize * 4
    const weightBase = weightsAccessor?.byteOffset ?? 0
    const weightScale =
        weightType === 5121 ? 1 / 255 : weightType === 5123 ? 1 / 65535 : 1

    for (let v = 0; v < positions.count; v++) {
        const p = posBase + v * posStride
        const px = posView.getFloat32(p, true)
        const py = posView.getFloat32(p + 4, true)
        const pz = posView.getFloat32(p + 8, true)

        let x = 0
        let y = 0
        let z = 0
        for (let k = 0; k < 4; k++) {
            let weight = k === 0 ? 1 : 0
            let jointIndex = 0
            if (jointView) {
                const o = jointBase + v * jointStride + k * jointSize
                jointIndex =
                    jointSize === 1
                        ? jointView.getUint8(o)
                        : jointSize === 2
                          ? jointView.getUint16(o, true)
                          : jointView.getUint32(o, true)
            }
            if (weightView) {
                const o = weightBase + v * weightStride + k * weightSize
                const raw =
                    weightType === 5126
                        ? weightView.getFloat32(o, true)
                        : weightType === 5123
                          ? weightView.getUint16(o, true)
                          : weightView.getUint8(o)
                weight = raw * weightScale
            }
            if (weight === 0) {
                continue
            }
            const palette = palettes[jointIndex]
            if (!palette) {
                continue
            }
            x +=
                weight *
                (palette[0]! * px +
                    palette[4]! * py +
                    palette[8]! * pz +
                    palette[12]!)
            y +=
                weight *
                (palette[1]! * px +
                    palette[5]! * py +
                    palette[9]! * pz +
                    palette[13]!)
            z +=
                weight *
                (palette[2]! * px +
                    palette[6]! * py +
                    palette[10]! * pz +
                    palette[14]!)
        }
        scratchBlended[0] = x
        scratchBlended[1] = y
        scratchBlended[2] = z
        expandPoint(aabb, scratchBlended)
    }
    return true
}

/**
 * Mesh accessor (bind-pose) bounds transformed into world space. For SKINNED
 * meshes the renderer IGNORES the mesh node's own world transform — vertices
 * are placed by the joint palette (jointWorld × inverseBind) — so deriving
 * bounds from the mesh world matrix misses the joint chain's internal scales
 * (Shrek.glb has a 0.01 cm→m node inside the joint chain that the mesh nodes
 * do not carry — its box came out 100× the rendered model). Skinned meshes
 * therefore go through `addSkinnedBoundsExact` (the GPU blend math on the
 * CPU); the fallback is the union of the accessor box transformed by every
 * WEIGHTED joint's palette matrix — weighted-only because motion-root/effect
 * joints no vertex references have inverse-binds in a different space and
 * would blow the union up.
 */
function addMeshBounds(scene: IScene, gameObject: IGameObject, aabb: IAabb) {
    const mesh = gameObject.getComponent(EntityTypes.mesh) as IMesh | undefined
    const min = mesh?.positions.min
    const max = mesh?.positions.max
    if (!mesh || !min || !max || min.length < 3 || max.length < 3) {
        return
    }
    const skin = mesh.skin
    if (skin && skin.jointCount > 0) {
        if (addSkinnedBoundsExact(scene, mesh, skin, aabb)) {
            return
        }
        const center = vec3.create(
            (min[0]! + max[0]!) / 2,
            (min[1]! + max[1]!) / 2,
            (min[2]! + max[2]!) / 2
        )
        const half = vec3.create(
            (max[0]! - min[0]!) / 2,
            (max[1]! - min[1]!) / 2,
            (max[2]! - min[2]!) / 2
        )
        const weighted = collectWeightedJoints(scene, mesh)
        for (let j = 0; j < skin.jointCount; j++) {
            if (weighted && !weighted.has(j)) {
                continue
            }
            const joint = skin.joints[j]
            if (!joint) {
                continue
            }
            scene.objectManager.resolveWorldMatrix(joint, scratchJointWorld)
            const inverseBind = skin.inverseBindMatrices.subarray(
                j * 16,
                (j + 1) * 16
            ) as Mat4
            // same product the GPU palette uses: jointWorld × inverseBind
            mat4.multiply(scratchJointWorld, inverseBind, scratchPalette)
            expandBoxThroughMatrix(aabb, center, half, scratchPalette)
        }
        return
    }
    expandLocalBox(
        scene,
        gameObject,
        aabb,
        vec3.create(
            (min[0]! + max[0]!) / 2,
            (min[1]! + max[1]!) / 2,
            (min[2]! + max[2]!) / 2
        ),
        vec3.create(
            (max[0]! - min[0]!) / 2,
            (max[1]! - min[1]!) / 2,
            (max[2]! - min[2]!) / 2
        )
    )
}

/**
 * World-space AABB of a document node: the union of its own mesh/collider
 * bounds and those of its ASSET-OWNED descendants (the uploaded model
 * subtree). Tracked child nodes are skipped — they get their own proxies.
 * Meshless nodes (lights, cameras, empties) fall back to an icon box at the
 * node position.
 */
export function computeNodeAabb(
    scene: IScene,
    bindings: DocumentBindings,
    gameObject: IGameObject,
    options?: { colliders?: boolean }
): IAabb {
    const includeColliders = options?.colliders !== false
    const aabb: IAabb = {
        min: vec3.create(Infinity, Infinity, Infinity),
        max: vec3.create(-Infinity, -Infinity, -Infinity),
    }

    const walk = (go: IGameObject, isRoot: boolean) => {
        addMeshBounds(scene, go, aabb)
        if (includeColliders) {
            for (const box of colliderLocalBox(go)) {
                expandLocalBox(scene, go, aabb, box.center, box.half)
            }
        }
        if (!isRoot) {
            return
        }
        // descend only into asset-owned descendants (model uploads) —
        // tracked children are selectable on their own
        const path = scene.objectManager.getObjectPath(go)
        const content = path
            ? scene.objectManager.sceneTree.getNodeContentAt(path)
            : null
        content?.children?.forEach((child) => {
            if (bindings.isAssetOwned(child.gameObject.id)) {
                walk(child.gameObject, false)
            }
        })
    }

    // for a model node, the meshes live on the asset-owned upload subtree —
    // walk it fully (asset-owned children of asset-owned children too)
    const walkOwned = (go: IGameObject) => {
        addMeshBounds(scene, go, aabb)
        const path = scene.objectManager.getObjectPath(go)
        const content = path
            ? scene.objectManager.sceneTree.getNodeContentAt(path)
            : null
        content?.children?.forEach((child) => {
            if (bindings.isAssetOwned(child.gameObject.id)) {
                walkOwned(child.gameObject)
            }
        })
    }

    walk(gameObject, true)
    if (bindings.modelRootOf(gameObject.id)) {
        walkOwned(bindings.modelRootOf(gameObject.id)!)
    }

    if (!Number.isFinite(aabb.min[0]) || !Number.isFinite(aabb.max[0])) {
        // meshless node: icon box at its world position
        scene.objectManager.resolveWorldMatrix(gameObject, scratchWorld)
        const center = vec3.create(
            scratchWorld[12]!,
            scratchWorld[13]!,
            scratchWorld[14]!
        )
        aabb.min = vec3.sub(
            center,
            vec3.create(ICON_HALF, ICON_HALF, ICON_HALF),
            vec3.create()
        )
        aabb.max = vec3.add(
            center,
            vec3.create(ICON_HALF, ICON_HALF, ICON_HALF),
            vec3.create()
        )
    }
    return aabb
}

export class PickProxies {
    #scene: IScene
    #editorRoot: IGameObject
    #bindings: DocumentBindings
    #proxies = new Map<string, IGameObject>()
    #nodeIdByProxy = new Map<string, string>()

    constructor(
        scene: IScene,
        editorRoot: IGameObject,
        bindings: DocumentBindings
    ) {
        this.#scene = scene
        this.#editorRoot = editorRoot
        this.#bindings = bindings
    }

    /** rebuild every proxy from the current tracked-node set */
    rebuild() {
        for (const nodeId of [...this.#proxies.keys()]) {
            this.removeNode(nodeId)
        }
        for (const [nodeId] of this.#bindings.nodeEntries()) {
            this.addNode(nodeId)
        }
    }

    addNode(nodeId: string) {
        const target = this.#bindings.gameObjectByNodeId(nodeId)
        if (!target || this.#proxies.has(nodeId)) {
            return
        }

        // meshless light nodes are anchored at their gizmo's world position
        // (directional gizmos render at the world origin, far from the node
        // itself) so the click target is what the user actually sees
        const gizmoAnchor = this.#gizmoAnchorOf(target)

        let center: Vec3
        let halfExtents: Vec3
        let layers: { membership: number; filter: number }
        if (gizmoAnchor) {
            center = vec3.clone(gizmoAnchor)
            halfExtents = vec3.create(ICON_HALF, ICON_HALF, ICON_HALF)
            layers = { ...GIZMO_PICK_LAYERS }
        } else {
            const aabb = computeNodeAabb(this.#scene, this.#bindings, target)
            center = vec3.scale(
                vec3.add(aabb.min, aabb.max, vec3.create()),
                0.5,
                vec3.create()
            )
            const size = vec3.sub(aabb.max, aabb.min, vec3.create())
            halfExtents = vec3.create(
                Math.max(size[0]! / 2, MIN_HALF),
                Math.max(size[1]! / 2, MIN_HALF),
                Math.max(size[2]! / 2, MIN_HALF)
            )
            layers = { ...EDITOR_PICK_LAYERS }
        }

        const proxy = new GameObject()
        proxy.name = `pick (${target.name})`
        const transform = new Transform(proxy)
        transform.translate(center)
        this.#scene.objectManager.addObject(proxy, this.#editorRoot)
        new RigidBody(proxy, this.#scene.physics, { type: 'static' })
        new Collider(proxy, this.#scene.physics, {
            shape: { type: 'box', halfExtents },
            layers,
        })

        this.#proxies.set(nodeId, proxy)
        this.#nodeIdByProxy.set(proxy.id, nodeId)
    }

    /**
     * The gizmo world anchor for a MESHLESS light or camera node — where its
     * visible gizmo renders and therefore where its pick proxy belongs
     * (directional light gizmos sit at the world origin, far from the node).
     * Nodes with their own bounds (mesh/collider/model) pick through those
     * instead; other meshless nodes fall back to the regular AABB path.
     */
    #gizmoAnchorOf(target: IGameObject): Vec3 | undefined {
        const hasOwnBounds =
            target.getComponent(EntityTypes.mesh) !== undefined ||
            target.getComponents(EntityTypes.collider).length > 0 ||
            this.#bindings.modelRootOf(target.id) !== undefined
        if (hasOwnBounds) {
            return undefined
        }
        if (
            target instanceof PerspectiveCamera ||
            target.getComponents(EntityTypes.audioSource).length > 0
        ) {
            const world = this.#scene.objectManager.resolveWorldMatrix(
                target,
                scratchGizmoWorld
            )
            return vec3.create(world[12]!, world[13]!, world[14]!)
        }
        const light = target.getComponents(EntityTypes.light)[0] as
            ILightSourceV2 | undefined
        return light?.gizmoPosition ?? undefined
    }

    removeNode(nodeId: string) {
        const proxy = this.#proxies.get(nodeId)
        if (!proxy) {
            return
        }
        this.#nodeIdByProxy.delete(proxy.id)
        this.#proxies.delete(nodeId)
        this.#scene.destroyGameObject(proxy)
    }

    /** recompute a node's proxy (transform/scale/component changes) */
    updateNode(nodeId: string) {
        if (!this.#proxies.has(nodeId)) {
            this.addNode(nodeId)
            return
        }
        this.removeNode(nodeId)
        this.addNode(nodeId)
    }

    /** the document node a picked proxy GameObject belongs to */
    nodeIdFor(gameObjectId: string): string | undefined {
        return this.#nodeIdByProxy.get(gameObjectId)
    }

    get count(): number {
        return this.#proxies.size
    }
}
