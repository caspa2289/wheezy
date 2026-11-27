import { vec3, vec4, type Vec3 } from 'wgpu-matrix'
import {
    GameObject,
    type GLTFAccessor,
    type ICollider,
    type IGameObject,
    type IMaterial,
    type IMaterialTexture,
    type IScene,
    Mesh,
    PhysicsLayer,
    renderer,
    Transform,
} from '@wheezy/engine'
import { buildWireframe } from './wireframe'

// marker look: shaded like any mesh (dim green albedo) plus a fraction of
// the color as emission so gizmos stay visible in unlit corners — the
// LightGizmo recipe
const GIZMO_COLOR = [0.15, 0.75, 0.3] as const
const GIZMO_EMISSION = 0.35
const CIRCLE_SEGMENTS = 32
const ARC_SEGMENTS = 8
/** stand-in marker for shapes without a gizmo mesh (convex hull, trimesh) */
const FALLBACK_MARKER_RADIUS = 0.06

interface MeshAccessors {
    positions: GLTFAccessor
    indices: GLTFAccessor
    normals: GLTFAccessor
    uvs: GLTFAccessor
    tangents: GLTFAccessor
}

interface GizmoPart {
    marker: IGameObject
    attached: boolean
    /** collider.shapeVersion the marker geometry was built from */
    version: number
}

/**
 * Debug markers for colliders: one emissive green mesh per Collider, shaped
 * to its exact dimensions (box/sphere/capsule/cylinder; convex hulls and
 * trimeshes get a small marker sphere at their offset). Colliders on the
 * GIZMO pick layer are skipped (invisible editor pick helpers — the light /
 * camera gizmos already render there). Markers are children
 * of the collider's body GameObject at the collider's local offset, so they
 * ride along with simulated motion for free. The scene's `gizmoSyncers`
 * hooks drive `sync` every frame before the traversal; visibility is up to
 * the registering side (`registerDefaultGizmos` gates on the profiler HUD's
 * "collider gizmos" checkbox, the editor on its own toggles). Meshes and
 * their GPU buffers survive detach/re-attach toggling.
 */
export class PhysicsGizmo {
    static #parts = new WeakMap<ICollider, GizmoPart>()
    static #material?: IMaterial
    static #white?: IMaterialTexture
    static #black?: IMaterialTexture

    public static sync(scene: IScene, enabled: boolean) {
        for (const collider of scene.physics.colliders) {
            // gizmo-anchored pick proxies are invisible pick helpers — the
            // light gizmo marker already renders at their position
            if (collider.layers.membership & PhysicsLayer.GIZMO) {
                continue
            }
            let parts = this.#parts.get(collider)

            if (enabled) {
                // the shape dimensions changed live (Collider.reshape) —
                // rebuild the marker from the new geometry
                if (parts && parts.version !== collider.shapeVersion) {
                    scene.destroyGameObject(parts.marker)
                    this.#parts.delete(collider)
                    parts = undefined
                }
                const part = parts ?? this.#create(scene, collider)
                if (!part.attached) {
                    scene.objectManager.addObject(part.marker, collider.parent)
                    part.attached = true
                }
                continue
            }

            if (parts?.attached) {
                scene.objectManager.destroyObject(parts.marker)
                parts.attached = false
            }
        }
    }

    static #create(scene: IScene, collider: ICollider): GizmoPart {
        const geometry = buildGizmoGeometry(collider)
        const accessors = registerGeometry(scene, collider.id, geometry)
        const material = (this.#material ??= this.#createMaterial(
            renderer.device
        ))

        const marker = new GameObject()
        marker.name = `collider gizmo (${collider.parent.name})`
        const transform = new Transform(marker)
        transform.translate(collider.offset)
        new Mesh(
            marker,
            accessors.positions,
            accessors.indices,
            accessors.normals,
            accessors.uvs,
            accessors.tangents,
            material
        ).castShadow = false

        const part: GizmoPart = {
            marker,
            attached: false,
            version: collider.shapeVersion,
        }
        this.#parts.set(collider, part)
        return part
    }

    static #createMaterial(device: GPUDevice): IMaterial {
        const sampler = device.createSampler({
            magFilter: 'nearest',
            minFilter: 'nearest',
        })
        const white = (this.#white ??= {
            view: createSolidTexture(device, [255, 255, 255, 255]),
            sampler,
        })
        const black = (this.#black ??= {
            view: createSolidTexture(device, [0, 0, 0, 255]),
            sampler,
        })
        return {
            name: 'collider gizmo material',
            baseColorFactor: vec4.create(
                GIZMO_COLOR[0],
                GIZMO_COLOR[1],
                GIZMO_COLOR[2],
                1
            ),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.create(...GIZMO_COLOR),
            baseColorTexture: white,
            metallicRoughnessTexture: white,
            normalTexture: white,
            occlusionTexture: white,
            emissiveTexture: {
                view: createSolidTexture(device, [
                    Math.round(GIZMO_COLOR[0] * GIZMO_EMISSION * 255),
                    Math.round(GIZMO_COLOR[1] * GIZMO_EMISSION * 255),
                    Math.round(GIZMO_COLOR[2] * GIZMO_EMISSION * 255),
                    255,
                ]),
                sampler,
            },
        }
    }
}

interface GeneratedMesh {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

/** exact-dimension WIREFRAME marker mesh for a collider's shape */
export function buildGizmoGeometry(collider: ICollider): GeneratedMesh {
    const { shape } = collider
    const segments: Segment[] = []
    let extent: number
    switch (shape.type) {
        case 'box': {
            const hx = shape.halfExtents[0]!
            const hy = shape.halfExtents[1]!
            const hz = shape.halfExtents[2]!
            extent = Math.max(hx, hy, hz) * 2
            boxSegments(segments, hx, hy, hz)
            break
        }
        case 'sphere':
            extent = shape.radius * 2
            greatCircleSegments(segments, shape.radius)
            break
        case 'capsule':
            extent = (shape.halfHeight + shape.radius) * 2
            capsuleSegments(segments, shape.halfHeight, shape.radius)
            break
        case 'cylinder':
            extent = Math.max(shape.halfHeight, shape.radius) * 2
            cylinderSegments(segments, shape.halfHeight, shape.radius)
            break
        // hull/trimesh visualization would need hull extraction / raw triangle
        // data — a small octahedron marker keeps them visible without it
        default:
            extent = FALLBACK_MARKER_RADIUS * 2
            octahedronSegments(segments, FALLBACK_MARKER_RADIUS)
            break
    }
    const thickness = Math.min(Math.max(extent * 0.012, 0.004), 0.05)
    return buildWireframe(segments, thickness)
}

interface Segment {
    from: Vec3
    to: Vec3
}

function seg(
    segments: Segment[],
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number
) {
    segments.push({
        from: vec3.create(ax, ay, az),
        to: vec3.create(bx, by, bz),
    })
}

function boxSegments(segments: Segment[], hx: number, hy: number, hz: number) {
    const corners: Array<[number, number, number]> = [
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, -hy, hz],
        [-hx, -hy, hz],
        [-hx, hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
        [-hx, hy, hz],
    ]
    const edges: Array<[number, number]> = [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
        [4, 5],
        [5, 6],
        [6, 7],
        [7, 4],
        [0, 4],
        [1, 5],
        [2, 6],
        [3, 7],
    ]
    for (const [a, b] of edges) {
        const from = corners[a]!
        const to = corners[b]!
        seg(segments, from[0]!, from[1]!, from[2]!, to[0]!, to[1]!, to[2]!)
    }
}

/** circle of `radius` around `center` in the given principal plane */
function circleSegments(
    segments: Segment[],
    center: Vec3,
    radius: number,
    plane: 'xz' | 'xy' | 'yz'
) {
    const point = (theta: number): Vec3 => {
        const c = radius * Math.cos(theta)
        const s = radius * Math.sin(theta)
        return plane === 'xz'
            ? vec3.create(center[0]! + c, center[1]!, center[2]! + s)
            : plane === 'xy'
              ? vec3.create(center[0]! + c, center[1]! + s, center[2]!)
              : vec3.create(center[0]!, center[1]! + c, center[2]! + s)
    }
    for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
        segments.push({
            from: point((i / CIRCLE_SEGMENTS) * Math.PI * 2),
            to: point(((i + 1) / CIRCLE_SEGMENTS) * Math.PI * 2),
        })
    }
}

/** the three orthogonal great circles — the classic sphere gizmo look */
function greatCircleSegments(segments: Segment[], radius: number) {
    const center = vec3.create(0, 0, 0)
    circleSegments(segments, center, radius, 'xz')
    circleSegments(segments, center, radius, 'xy')
    circleSegments(segments, center, radius, 'yz')
}

function capsuleSegments(
    segments: Segment[],
    halfHeight: number,
    radius: number
) {
    circleSegments(segments, vec3.create(0, halfHeight, 0), radius, 'xz')
    circleSegments(segments, vec3.create(0, -halfHeight, 0), radius, 'xz')
    // four side lines
    seg(segments, radius, halfHeight, 0, radius, -halfHeight, 0)
    seg(segments, -radius, halfHeight, 0, -radius, -halfHeight, 0)
    seg(segments, 0, halfHeight, radius, 0, -halfHeight, radius)
    seg(segments, 0, halfHeight, -radius, 0, -halfHeight, -radius)
    // cap arcs in the two vertical planes (quarter circles)
    for (const sign of [1, -1]) {
        const base = sign * halfHeight
        for (let i = 0; i < ARC_SEGMENTS; i++) {
            const t0 = (i / ARC_SEGMENTS) * (Math.PI / 2)
            const t1 = ((i + 1) / ARC_SEGMENTS) * (Math.PI / 2)
            // z = 0 plane
            seg(
                segments,
                radius * Math.cos(t0),
                base + sign * radius * Math.sin(t0),
                0,
                radius * Math.cos(t1),
                base + sign * radius * Math.sin(t1),
                0
            )
            // x = 0 plane
            seg(
                segments,
                0,
                base + sign * radius * Math.sin(t0),
                radius * Math.cos(t0),
                0,
                base + sign * radius * Math.sin(t1),
                radius * Math.cos(t1)
            )
        }
    }
}

function cylinderSegments(
    segments: Segment[],
    halfHeight: number,
    radius: number
) {
    circleSegments(segments, vec3.create(0, halfHeight, 0), radius, 'xz')
    circleSegments(segments, vec3.create(0, -halfHeight, 0), radius, 'xz')
    seg(segments, radius, halfHeight, 0, radius, -halfHeight, 0)
    seg(segments, -radius, halfHeight, 0, -radius, -halfHeight, 0)
    seg(segments, 0, halfHeight, radius, 0, -halfHeight, radius)
    seg(segments, 0, halfHeight, -radius, 0, -halfHeight, -radius)
}

function octahedronSegments(segments: Segment[], radius: number) {
    const vertices: Array<[number, number, number]> = [
        [radius, 0, 0],
        [-radius, 0, 0],
        [0, radius, 0],
        [0, -radius, 0],
        [0, 0, radius],
        [0, 0, -radius],
    ]
    for (let a = 0; a < vertices.length; a++) {
        for (let b = a + 1; b < vertices.length; b++) {
            // skip antipodal pairs (they would cut through the center)
            if (a + b === 1 || a + b === 5 || (a === 2 && b === 3)) {
                continue
            }
            const from = vertices[a]!
            const to = vertices[b]!
            seg(segments, from[0]!, from[1]!, from[2]!, to[0]!, to[1]!, to[2]!)
        }
    }
}

function registerGeometry(
    scene: IScene,
    colliderId: string,
    mesh: GeneratedMesh
): MeshAccessors {
    const register = (
        attribute: string,
        data: Float32Array | Uint16Array,
        byteStride: number,
        elementType: GLTFAccessor['elementType'],
        componentType: number,
        count: number,
        usage: GPUBufferUsageFlags
    ): GLTFAccessor => {
        const bufferId = `wheezy-collider-gizmo-${colliderId}-${attribute}`
        // always overwrite: a reshape rebuild reuses the same ids and must
        // upload the NEW geometry (the mesh reads the buffer on build)
        scene.bufferStorage.buffers.set(bufferId, data.buffer as ArrayBuffer)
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

    return {
        positions: register(
            'positions',
            mesh.positions,
            12,
            'float32x3',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        normals: register(
            'normals',
            mesh.normals,
            12,
            'float32x3',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        tangents: register(
            'tangents',
            mesh.tangents,
            12,
            'float32x3',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        uvs: register(
            'uvs',
            mesh.uvs,
            8,
            'float32x2',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        indices: register(
            'indices',
            mesh.indices,
            2,
            'uint16',
            5123,
            mesh.indices.length,
            GPUBufferUsage.INDEX
        ),
    }
}

function createSolidTexture(device: GPUDevice, rgba: number[]): GPUTextureView {
    const texture = device.createTexture({
        label: 'collider gizmo texture',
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
    return texture.createView()
}
