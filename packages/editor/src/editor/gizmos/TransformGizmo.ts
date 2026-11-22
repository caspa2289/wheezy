import {
    type GLTFAccessor,
    type IGameObject,
    type IMaterial,
    type IMesh,
    type IScene,
    GameObject,
    Mesh,
    renderer,
    Transform,
} from '@wheezy/engine'
import { mat4, vec3, vec4, type Mat4, type Vec3, type Vec4 } from 'wgpu-matrix'
import { type DocumentBindings } from '../../runtime'
import { screenRay, type IScreenRay } from '../picking/screenRay'

/**
 * Transform gizmo: translate (arrows) / rotate (rings) / scale (shaft + tip
 * cube) handles on the selected node, drawn under the `__editor` subtree
 * with the procedural-mesh recipe. Handle picking and dragging are
 * editor-side screen/plane math (handles are transient UI, NOT physics
 * colliders — object picking stays the physics-raycast path). A drag writes
 * the live matrix directly for preview; the caller commits ONE undoable
 * command on pointer-up via `endDrag()`'s {from, to} matrices.
 *
 * The gizmo keeps a constant screen size: `sync(camera)` repositions it at
 * the node's world pivot and scales it by camera distance every frame.
 */

export type TTransformTool = 'translate' | 'rotate' | 'scale'
export type TGizmoAxis = 'x' | 'y' | 'z'

const HANDLE_LENGTH = 1.0
const SHAFT_LENGTH = 0.72
const SHAFT_THICKNESS = 0.016
const HEAD_LENGTH = 0.28
const HEAD_RADIUS = 0.05
const SCALE_TIP_HALF = 0.045
const RING_RADIUS = 0.8
const RING_THICKNESS = 0.016
const RING_SEGMENTS = 48
const GIZMO_SCREEN_FACTOR = 0.16
const HANDLE_HIT_PX = 10

const AXIS_COLORS: Record<TGizmoAxis, Vec3> = {
    x: vec3.create(0.9, 0.25, 0.2),
    y: vec3.create(0.3, 0.85, 0.3),
    z: vec3.create(0.3, 0.55, 0.95),
}

const AXES: Record<TGizmoAxis, Vec3> = {
    x: vec3.create(1, 0, 0),
    y: vec3.create(0, 1, 0),
    z: vec3.create(0, 0, 1),
}

// ---------- geometry building ----------

interface GizmoGeometry {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

class GizmoBuilder {
    positions: number[] = []
    normals: number[] = []
    tangents: number[] = []
    uvs: number[] = []
    indices: number[] = []

    /** oriented box from a center and three orthogonal half-axis vectors */
    box(center: Vec3, hx: Vec3, hy: Vec3, hz: Vec3) {
        // enforce a right-handed basis so the shared face windings give
        // outward normals
        if (vec3.dot(vec3.cross(hx, hy, vec3.create()), hz) < 0) {
            const swap = hy
            hy = hz
            hz = swap
        }
        const n = (v: Vec3) => {
            const len = vec3.len(v) || 1
            return vec3.scale(v, 1 / len, vec3.create())
        }
        const nx = n(hx)
        const ny = n(hy)
        const nz = n(hz)
        const corner = (sx: number, sy: number, sz: number): Vec3 =>
            vec3.create(
                center[0]! + sx * hx[0]! + sy * hy[0]! + sz * hz[0]!,
                center[1]! + sx * hx[1]! + sy * hy[1]! + sz * hz[1]!,
                center[2]! + sx * hx[2]! + sy * hy[2]! + sz * hz[2]!
            )
        type Face = {
            corners: Vec3[]
            normal: Vec3
            tangent: Vec3
        }
        const faces: Face[] = [
            {
                corners: [
                    corner(1, -1, 1),
                    corner(1, -1, -1),
                    corner(1, 1, -1),
                    corner(1, 1, 1),
                ],
                normal: nx,
                tangent: ny,
            },
            {
                corners: [
                    corner(-1, -1, -1),
                    corner(-1, -1, 1),
                    corner(-1, 1, 1),
                    corner(-1, 1, -1),
                ],
                normal: vec3.scale(nx, -1, vec3.create()),
                tangent: ny,
            },
            {
                corners: [
                    corner(-1, 1, 1),
                    corner(1, 1, 1),
                    corner(1, 1, -1),
                    corner(-1, 1, -1),
                ],
                normal: ny,
                tangent: nx,
            },
            {
                corners: [
                    corner(-1, -1, -1),
                    corner(1, -1, -1),
                    corner(1, -1, 1),
                    corner(-1, -1, 1),
                ],
                normal: vec3.scale(ny, -1, vec3.create()),
                tangent: nx,
            },
            {
                corners: [
                    corner(-1, -1, 1),
                    corner(1, -1, 1),
                    corner(1, 1, 1),
                    corner(-1, 1, 1),
                ],
                normal: nz,
                tangent: nx,
            },
            {
                corners: [
                    corner(1, -1, -1),
                    corner(-1, -1, -1),
                    corner(-1, 1, -1),
                    corner(1, 1, -1),
                ],
                normal: vec3.scale(nz, -1, vec3.create()),
                tangent: nx,
            },
        ]
        const faceUvs: Array<[number, number]> = [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
        ]
        for (const face of faces) {
            const first = this.positions.length / 3
            for (let i = 0; i < 4; i++) {
                this.positions.push(...face.corners[i]!)
                this.normals.push(...face.normal)
                this.tangents.push(...face.tangent)
                this.uvs.push(...faceUvs[i]!)
            }
            this.indices.push(
                first,
                first + 1,
                first + 2,
                first,
                first + 2,
                first + 3
            )
        }
    }

    /** cone with apex A over a base circle (center B, radius r) around axis B→A */
    cone(
        apex: Vec3,
        baseCenter: Vec3,
        radius: number,
        axis: Vec3,
        segments = 8
    ) {
        // orthonormal (u, v) with u × v = axis
        const helper =
            Math.abs(axis[1]!) < 0.9
                ? vec3.create(0, 1, 0)
                : vec3.create(1, 0, 0)
        const u = vec3.normalize(vec3.cross(helper, axis, vec3.create()))
        const v = vec3.cross(axis, u, vec3.create())
        const base: Vec3[] = []
        for (let i = 0; i < segments; i++) {
            const theta = (2 * Math.PI * i) / segments
            base.push(
                vec3.create(
                    baseCenter[0]! +
                        radius *
                            (Math.cos(theta) * u[0]! + Math.sin(theta) * v[0]!),
                    baseCenter[1]! +
                        radius *
                            (Math.cos(theta) * u[1]! + Math.sin(theta) * v[1]!),
                    baseCenter[2]! +
                        radius *
                            (Math.cos(theta) * u[2]! + Math.sin(theta) * v[2]!)
                )
            )
        }
        for (let i = 0; i < segments; i++) {
            const a = base[i]!
            const b = base[(i + 1) % segments]!
            // side triangle, outward winding (apex, b_i, b_i+1)
            const first = this.positions.length / 3
            const e1 = vec3.sub(a, apex, vec3.create())
            const e2 = vec3.sub(b, apex, vec3.create())
            const normal = vec3.normalize(vec3.cross(e1, e2, vec3.create()))
            this.positions.push(...apex, ...a, ...b)
            for (let k = 0; k < 3; k++) {
                this.normals.push(...normal)
                this.tangents.push(...vec3.normalize(e1, vec3.create()))
            }
            this.uvs.push(0.5, 1, 0, 0, 1, 0)
            this.indices.push(first, first + 1, first + 2)
        }
    }

    build(): GizmoGeometry {
        return {
            positions: new Float32Array(this.positions),
            normals: new Float32Array(this.normals),
            tangents: new Float32Array(this.tangents),
            uvs: new Float32Array(this.uvs),
            indices: new Uint16Array(this.indices),
            vertexCount: this.positions.length / 3,
        }
    }
}

const scaled = (v: Vec3, s: number): Vec3 => vec3.scale(v, s, vec3.create())

function buildAxisGeometry(
    tool: TTransformTool,
    axis: TGizmoAxis
): GizmoGeometry {
    const builder = new GizmoBuilder()
    const a = AXES[axis]
    // perpendicular frame (u × v = a)
    const u = AXES[axis === 'x' ? 'y' : axis === 'y' ? 'z' : 'x']
    const v = vec3.cross(a, u, vec3.create())

    if (tool === 'translate') {
        builder.box(
            scaled(a, SHAFT_LENGTH / 2),
            scaled(a, SHAFT_LENGTH / 2),
            scaled(u, SHAFT_THICKNESS),
            scaled(v, SHAFT_THICKNESS)
        )
        builder.cone(
            scaled(a, HANDLE_LENGTH),
            scaled(a, HANDLE_LENGTH - HEAD_LENGTH),
            HEAD_RADIUS,
            a
        )
    } else if (tool === 'scale') {
        builder.box(
            scaled(a, SHAFT_LENGTH / 2),
            scaled(a, SHAFT_LENGTH / 2),
            scaled(u, SHAFT_THICKNESS),
            scaled(v, SHAFT_THICKNESS)
        )
        builder.box(
            scaled(a, HANDLE_LENGTH - SCALE_TIP_HALF),
            scaled(a, SCALE_TIP_HALF),
            scaled(u, SCALE_TIP_HALF),
            scaled(v, SCALE_TIP_HALF)
        )
    } else {
        // rotate: ring of segment boxes in the plane perpendicular to a
        const circumference = 2 * Math.PI * RING_RADIUS
        const segLen = (circumference / RING_SEGMENTS) * 1.35
        for (let i = 0; i < RING_SEGMENTS; i++) {
            const theta = (2 * Math.PI * (i + 0.5)) / RING_SEGMENTS
            const radial = vec3.add(
                scaled(u, Math.cos(theta)),
                scaled(v, Math.sin(theta)),
                vec3.create()
            )
            const tangent = vec3.add(
                scaled(u, -Math.sin(theta)),
                scaled(v, Math.cos(theta)),
                vec3.create()
            )
            builder.box(
                scaled(radial, RING_RADIUS),
                scaled(tangent, segLen / 2),
                scaled(a, RING_THICKNESS),
                scaled(radial, RING_THICKNESS)
            )
        }
    }
    return builder.build()
}

// ---------- drag math helpers ----------

const scratchRay: IScreenRay = {
    origin: vec3.create(),
    direction: vec3.create(),
}

function rayPlane(
    ray: IScreenRay,
    planePoint: Vec3,
    planeNormal: Vec3,
    out: Vec3
): Vec3 | null {
    const denom = vec3.dot(ray.direction, planeNormal)
    if (Math.abs(denom) < 1e-8) {
        return null
    }
    const t =
        vec3.dot(vec3.sub(planePoint, ray.origin, vec3.create()), planeNormal) /
        denom
    if (t < 0) {
        return null
    }
    return vec3.addScaled(ray.origin, ray.direction, t, out)
}

/** Rodrigues rotation matrix (column-major) around a unit axis */
function axisRotation(axis: Vec3, angle: number, out: Mat4): Mat4 {
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    const t = 1 - c
    const x = axis[0]!
    const y = axis[1]!
    const z = axis[2]!
    out[0] = t * x * x + c
    out[1] = t * x * y + s * z
    out[2] = t * x * z - s * y
    out[3] = 0
    out[4] = t * x * y - s * z
    out[5] = t * y * y + c
    out[6] = t * y * z + s * x
    out[7] = 0
    out[8] = t * x * z + s * y
    out[9] = t * y * z - s * x
    out[10] = t * z * z + c
    out[11] = 0
    out[12] = 0
    out[13] = 0
    out[14] = 0
    out[15] = 1
    return out
}

interface DragState {
    axis: TGizmoAxis
    /** unit axis in WORLD space at drag start */
    axisWorld: Vec3
    pivot: Vec3
    fromMatrix: number[]
    startHit: Vec3
    /** rotate only: normalized (startHit − pivot) */
    startVector?: Vec3
    /** scale only: per-column scales + rotation basis of fromMatrix */
    decomposed?: { scales: Vec3; basis: [Vec3, Vec3, Vec3] }
    gizmoLength: number
}

export class TransformGizmo {
    #scene: IScene
    #bindings: DocumentBindings
    #editorRoot: IGameObject
    #canvas: HTMLCanvasElement

    #root?: IGameObject
    #axisNodes = new Map<TGizmoAxis, IGameObject>()
    #built = new Set<TTransformTool>()
    #materials?: Record<TGizmoAxis, IMaterial>
    #textures: GPUTexture[] = []

    #tool: TTransformTool = 'translate'
    #nodeId: string | null = null
    #gizmoScale = 1
    #pivot = vec3.create()
    #drag: DragState | null = null

    // scratch
    #mA = mat4.identity() as Mat4
    #mB = mat4.identity() as Mat4
    #vA = vec3.create()
    #vB = vec3.create()

    constructor(
        scene: IScene,
        bindings: DocumentBindings,
        editorRoot: IGameObject,
        canvas: HTMLCanvasElement
    ) {
        this.#scene = scene
        this.#bindings = bindings
        this.#editorRoot = editorRoot
        this.#canvas = canvas
    }

    get tool(): TTransformTool {
        return this.#tool
    }

    get dragging(): boolean {
        return this.#drag !== null
    }

    setTool(tool: TTransformTool) {
        if (this.#tool === tool) {
            return
        }
        this.#tool = tool
        this.#axisNodes.clear()
        this.#built.delete(tool)
        if (this.#nodeId) {
            this.#ensureBuilt()
            this.#attach()
        }
    }

    show(nodeId: string) {
        this.#nodeId = nodeId
        this.#ensureBuilt()
        this.#attach()
        // hide() may have zeroed the root matrix — restore the identity
        if (this.#root) {
            mat4.identity(this.#root.transform.matrix as Mat4)
        }
    }

    hide() {
        this.#nodeId = null
        this.#drag = null
        // zero-scale the root: the axis meshes degenerate to nothing without
        // touching the tree (removing/re-adding the root would orphan the
        // axis children's tree records)
        if (this.#root) {
            this.#root.transform.matrix.fill(0)
            this.#root.transform.matrix[15] = 1
        }
    }

    /** per-frame: reposition at the node pivot, constant size on screen */
    sync(camera: { position: Vec4 | Float32Array }) {
        if (!this.#nodeId || !this.#root) {
            return
        }
        const node = this.#bindings.gameObjectByNodeId(this.#nodeId)
        if (!node) {
            this.hide()
            return
        }
        this.#scene.objectManager.resolveWorldMatrix(node, this.#mB)
        vec3.set(this.#mB[12]!, this.#mB[13]!, this.#mB[14]!, this.#pivot)

        const camPos = camera.position
        const distance = Math.max(
            0.1,
            vec3.len(
                vec3.set(
                    camPos[0]! - this.#pivot[0]!,
                    camPos[1]! - this.#pivot[1]!,
                    camPos[2]! - this.#pivot[2]!,
                    this.#vA
                )
            )
        )
        this.#gizmoScale = distance * GIZMO_SCREEN_FACTOR

        // basis: node world rotation for the scale tool (handles along the
        // node's own axes), world axes otherwise
        const useNodeRotation = this.#tool === 'scale'
        const s = this.#gizmoScale
        for (let col = 0; col < 3; col++) {
            const source = useNodeRotation ? this.#mB : null
            const len = source
                ? Math.hypot(
                      source[col * 4]!,
                      source[col * 4 + 1]!,
                      source[col * 4 + 2]!
                  ) || 1
                : 1
            for (let row = 0; row < 3; row++) {
                this.#mA[col * 4 + row] = source
                    ? (source[col * 4 + row]! / len) * s
                    : col === row
                      ? s
                      : 0
            }
            this.#mA[col * 4 + 3] = 0
        }
        this.#mA[12] = this.#pivot[0]!
        this.#mA[13] = this.#pivot[1]!
        this.#mA[14] = this.#pivot[2]!
        this.#mA[15] = 1

        for (const axisNode of this.#axisNodes.values()) {
            mat4.copy(this.#mA, axisNode.transform.matrix)
        }
    }

    // ---------- handle picking (screen space) ----------

    pickHandle(clientX: number, clientY: number): TGizmoAxis | null {
        if (!this.#nodeId) {
            return null
        }
        const projection = this.#worldProjection()
        if (!projection) {
            return null
        }
        const originScreen = this.#project(projection, this.#pivot)
        if (!originScreen) {
            return null
        }
        let best: TGizmoAxis | null = null
        let bestDistance = HANDLE_HIT_PX
        for (const axis of ['x', 'y', 'z'] as TGizmoAxis[]) {
            const world = this.#axisWorld(axis, this.#vA)
            const tip = vec3.addScaled(
                this.#pivot,
                world,
                this.#gizmoScale * HANDLE_LENGTH,
                this.#vB
            )
            const tipScreen = this.#project(projection, tip)
            if (!tipScreen) {
                continue
            }
            const distance = segmentDistance(
                clientX,
                clientY,
                originScreen[0],
                originScreen[1],
                tipScreen[0],
                tipScreen[1]
            )
            if (distance < bestDistance) {
                bestDistance = distance
                best = axis
            }
        }
        return best
    }

    /** screen position of an axis handle's tip (headless-test surface) */
    handleScreenPosition(axis: TGizmoAxis): [number, number] | null {
        if (!this.#nodeId) {
            return null
        }
        const projection = this.#worldProjection()
        if (!projection) {
            return null
        }
        const world = this.#axisWorld(axis, this.#vA)
        const tip = vec3.addScaled(
            this.#pivot,
            world,
            this.#gizmoScale * HANDLE_LENGTH,
            this.#vB
        )
        return this.#project(projection, tip)
    }

    /** world-space direction of an axis handle (node basis for scale) */
    #axisWorld(axis: TGizmoAxis, out: Vec3): Vec3 {
        if (this.#tool !== 'scale') {
            return vec3.copy(AXES[axis], out)
        }
        const node = this.#node()
        if (!node) {
            return vec3.copy(AXES[axis], out)
        }
        this.#scene.objectManager.resolveWorldMatrix(node, this.#mB)
        const col = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
        vec3.set(
            this.#mB[col * 4]!,
            this.#mB[col * 4 + 1]!,
            this.#mB[col * 4 + 2]!,
            out
        )
        return vec3.normalize(out, out)
    }

    #node(): IGameObject | undefined {
        return this.#nodeId
            ? this.#bindings.gameObjectByNodeId(this.#nodeId)
            : undefined
    }

    #worldProjection(): Mat4 | null {
        const camera = this.#scene.camera
        mat4.multiply(camera.projectionMatrix, camera.view, this.#mA)
        return this.#mA
    }

    #project(viewProj: Mat4, point: Vec3): [number, number] | null {
        const x =
            viewProj[0]! * point[0]! +
            viewProj[4]! * point[1]! +
            viewProj[8]! * point[2]! +
            viewProj[12]!
        const y =
            viewProj[1]! * point[0]! +
            viewProj[5]! * point[1]! +
            viewProj[9]! * point[2]! +
            viewProj[13]!
        const w =
            viewProj[3]! * point[0]! +
            viewProj[7]! * point[1]! +
            viewProj[11]! * point[2]! +
            viewProj[15]!
        if (w <= 0) {
            return null
        }
        const rect = this.#canvas.getBoundingClientRect()
        return [
            ((x / w + 1) / 2) * rect.width + rect.left,
            ((1 - y / w) / 2) * rect.height + rect.top,
        ]
    }

    // ---------- dragging ----------

    beginDrag(axis: TGizmoAxis, clientX: number, clientY: number): boolean {
        const node = this.#node()
        if (!node) {
            return false
        }
        const ray = screenRay(
            this.#scene,
            this.#canvas,
            clientX,
            clientY,
            scratchRay
        )
        if (!ray) {
            return false
        }
        const axisWorld = this.#axisWorld(axis, vec3.create())
        const fromMatrix = Array.from(node.transform.matrix)
        const pivot = vec3.clone(this.#pivot)
        const startHit = vec3.create()

        let planeNormal: Vec3
        let startVector: Vec3 | undefined
        if (this.#tool === 'rotate') {
            planeNormal = axisWorld
        } else {
            // plane containing the axis, most facing the camera
            const cross = vec3.cross(ray.direction, axisWorld, vec3.create())
            if (vec3.len(cross) < 1e-6) {
                planeNormal = vec3.clone(ray.direction)
            } else {
                planeNormal = vec3.normalize(
                    vec3.cross(axisWorld, cross, vec3.create()),
                    vec3.create()
                )
            }
        }
        if (!rayPlane(ray, pivot, planeNormal, startHit)) {
            return false
        }
        if (this.#tool === 'rotate') {
            startVector = vec3.sub(startHit, pivot, vec3.create())
            if (vec3.len(startVector) < 1e-9) {
                return false
            }
            vec3.normalize(startVector, startVector)
        }

        this.#drag = {
            axis,
            axisWorld,
            pivot,
            fromMatrix,
            startHit: vec3.clone(startHit),
            startVector,
            decomposed:
                this.#tool === 'scale' ? decomposeBasis(fromMatrix) : undefined,
            gizmoLength: this.#gizmoScale * HANDLE_LENGTH,
        }
        return true
    }

    /** applies the drag to the live transform (preview); false when idle */
    updateDrag(clientX: number, clientY: number): boolean {
        const drag = this.#drag
        const node = this.#node()
        if (!drag || !node) {
            return false
        }
        const ray = screenRay(
            this.#scene,
            this.#canvas,
            clientX,
            clientY,
            scratchRay
        )
        if (!ray) {
            return false
        }
        const planeNormal =
            this.#tool === 'rotate'
                ? drag.axisWorld
                : (() => {
                      const cross = vec3.cross(
                          ray.direction,
                          drag.axisWorld,
                          vec3.create()
                      )
                      return vec3.len(cross) < 1e-6
                          ? ray.direction
                          : vec3.normalize(
                                vec3.cross(
                                    drag.axisWorld,
                                    cross,
                                    vec3.create()
                                ),
                                vec3.create()
                            )
                  })()
        const hit = vec3.create()
        if (!rayPlane(ray, drag.pivot, planeNormal, hit)) {
            return false
        }

        const out = node.transform.matrix
        if (this.#tool === 'translate') {
            const delta = vec3.dot(
                vec3.sub(hit, drag.startHit, vec3.create()),
                drag.axisWorld
            )
            mat4.copy(new Float32Array(drag.fromMatrix), out)
            out[12] = drag.fromMatrix[12]! + drag.axisWorld[0]! * delta
            out[13] = drag.fromMatrix[13]! + drag.axisWorld[1]! * delta
            out[14] = drag.fromMatrix[14]! + drag.axisWorld[2]! * delta
        } else if (this.#tool === 'scale') {
            const decomposed = drag.decomposed!
            const delta =
                vec3.dot(
                    vec3.sub(hit, drag.startHit, vec3.create()),
                    drag.axisWorld
                ) / drag.gizmoLength
            const factor = Math.max(0.01, 1 + delta)
            const axisIndex = drag.axis === 'x' ? 0 : drag.axis === 'y' ? 1 : 2
            for (let col = 0; col < 3; col++) {
                const scale =
                    col === axisIndex
                        ? decomposed.scales[col]! * factor
                        : decomposed.scales[col]!
                for (let row = 0; row < 3; row++) {
                    out[col * 4 + row] = decomposed.basis[col]![row]! * scale
                }
                out[col * 4 + 3] = 0
            }
            out[12] = drag.fromMatrix[12]!
            out[13] = drag.fromMatrix[13]!
            out[14] = drag.fromMatrix[14]!
            out[15] = 1
        } else {
            const vector = vec3.sub(hit, drag.pivot, vec3.create())
            if (vec3.len(vector) < 1e-9) {
                return false
            }
            vec3.normalize(vector, vector)
            const start = drag.startVector!
            const angle = Math.atan2(
                vec3.dot(
                    drag.axisWorld,
                    vec3.cross(start, vector, vec3.create())
                ),
                vec3.dot(start, vector)
            )
            // matrix = T(pivot) · R(axis, angle) · T(−pivot) · from
            const rotation = axisRotation(
                drag.axisWorld,
                angle,
                mat4.identity() as Mat4
            )
            const from = new Float32Array(drag.fromMatrix) as Mat4
            const translate = mat4.translation(drag.pivot)
            const untranslate = mat4.translation(
                vec3.scale(drag.pivot, -1, vec3.create())
            )
            mat4.multiply(
                translate,
                mat4.multiply(
                    rotation,
                    mat4.multiply(untranslate, from, this.#mB),
                    this.#mB
                ),
                this.#mB
            )
            mat4.copy(this.#mB, out)
        }
        return true
    }

    /** ends the drag; returns the matrices for ONE undoable command */
    endDrag(): { from: number[]; to: number[] } | null {
        const drag = this.#drag
        this.#drag = null
        if (!drag) {
            return null
        }
        const node = this.#node()
        if (!node) {
            return null
        }
        const to = Array.from(node.transform.matrix)
        if (to.every((value, i) => value === drag.fromMatrix[i])) {
            return null
        }
        return { from: drag.fromMatrix, to }
    }

    // ---------- construction ----------

    #ensureBuilt() {
        if (this.#built.has(this.#tool) && this.#root) {
            return
        }
        if (!this.#root) {
            const root = new GameObject()
            root.name = 'editor gizmo'
            new Transform(root)
            this.#root = root
        }
        this.#materials ??= {
            x: this.#createMaterial(AXIS_COLORS.x),
            y: this.#createMaterial(AXIS_COLORS.y),
            z: this.#createMaterial(AXIS_COLORS.z),
        }
        for (const axis of ['x', 'y', 'z'] as TGizmoAxis[]) {
            const geometry = buildAxisGeometry(this.#tool, axis)
            const go = new GameObject()
            go.name = `editor gizmo ${this.#tool} ${axis}`
            new Transform(go)
            new Mesh(
                go,
                this.#register(
                    `${axis}-positions`,
                    geometry.positions,
                    12,
                    'float32x3',
                    5126,
                    geometry.vertexCount,
                    GPUBufferUsage.VERTEX
                ),
                this.#register(
                    `${axis}-indices`,
                    geometry.indices,
                    2,
                    'uint16',
                    5123,
                    geometry.indices.length,
                    GPUBufferUsage.INDEX
                ),
                this.#register(
                    `${axis}-normals`,
                    geometry.normals,
                    12,
                    'float32x3',
                    5126,
                    geometry.vertexCount,
                    GPUBufferUsage.VERTEX
                ),
                this.#register(
                    `${axis}-uvs`,
                    geometry.uvs,
                    8,
                    'float32x2',
                    5126,
                    geometry.vertexCount,
                    GPUBufferUsage.VERTEX
                ),
                this.#register(
                    `${axis}-tangents`,
                    geometry.tangents,
                    12,
                    'float32x3',
                    5126,
                    geometry.vertexCount,
                    GPUBufferUsage.VERTEX
                ),
                this.#materials[axis]
            ).castShadow = false
            this.#scene.objectManager.addObject(go, this.#root)
            this.#axisNodes.set(axis, go)
        }
        this.#built.add(this.#tool)
    }

    #register(
        id: string,
        data: Float32Array | Uint16Array,
        byteStride: number,
        elementType: GLTFAccessor['elementType'],
        componentType: number,
        count: number,
        usage: GPUBufferUsageFlags
    ): GLTFAccessor {
        const bufferId = `wheezy-editor-gizmo-${this.#tool}-${id}`
        this.#scene.bufferStorage.buffers.set(
            bufferId,
            data.buffer as ArrayBuffer
        )
        return {
            byteStride,
            count,
            componentType,
            elementType,
            byteOffset: 0,
            byteLength: data.byteLength,
            bufferId,
            usage,
        }
    }

    #createMaterial(color: Vec3): IMaterial {
        const device = renderer.device
        const solid = (rgba: number[]) => {
            const texture = device.createTexture({
                label: 'transform gizmo texture',
                size: [1, 1, 1],
                format: 'rgba8unorm',
                usage:
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.COPY_DST |
                    GPUTextureUsage.RENDER_ATTACHMENT,
            })
            device.queue.writeTexture(
                { texture },
                new Uint8Array(rgba),
                { bytesPerRow: 4 },
                [1, 1, 1]
            )
            this.#textures.push(texture)
            return texture.createView()
        }
        const white = solid([255, 255, 255, 255])
        const emissive = solid([
            Math.round((color[0] ?? 0) * 255),
            Math.round((color[1] ?? 0) * 255),
            Math.round((color[2] ?? 0) * 255),
            255,
        ])
        const sampler = device.createSampler({
            magFilter: 'nearest',
            minFilter: 'nearest',
        })
        return {
            name: 'editor gizmo material',
            baseColorFactor: vec4.create(color[0]!, color[1]!, color[2]!, 1),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.clone(color),
            baseColorTexture: { view: white, sampler },
            metallicRoughnessTexture: { view: white, sampler },
            normalTexture: { view: white, sampler },
            occlusionTexture: { view: white, sampler },
            emissiveTexture: { view: emissive, sampler },
        }
    }

    #attach() {
        if (!this.#root) {
            return
        }
        if (this.#scene.objectManager.getObjectPath(this.#root)) {
            return
        }
        this.#scene.objectManager.addObject(this.#root, this.#editorRoot)
    }
}

/** column scales + orthonormal basis of a matrix (for the scale tool) */
function decomposeBasis(matrix: number[]): {
    scales: Vec3
    basis: [Vec3, Vec3, Vec3]
} {
    const scales = vec3.create(
        Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!) || 1e-7,
        Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!) || 1e-7,
        Math.hypot(matrix[8]!, matrix[9]!, matrix[10]!) || 1e-7
    )
    const basis: [Vec3, Vec3, Vec3] = [
        vec3.create(
            matrix[0]! / scales[0]!,
            matrix[1]! / scales[0]!,
            matrix[2]! / scales[0]!
        ),
        vec3.create(
            matrix[4]! / scales[1]!,
            matrix[5]! / scales[1]!,
            matrix[6]! / scales[1]!
        ),
        vec3.create(
            matrix[8]! / scales[2]!,
            matrix[9]! / scales[2]!,
            matrix[10]! / scales[2]!
        ),
    ]
    return { scales, basis }
}

function segmentDistance(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number
): number {
    const dx = bx - ax
    const dy = by - ay
    const lengthSq = dx * dx + dy * dy
    if (lengthSq === 0) {
        return Math.hypot(px - ax, py - ay)
    }
    let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq
    t = Math.max(0, Math.min(1, t))
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}
