import { vec3, vec4 } from 'wgpu-matrix'
import {
    type GLTFAccessor,
    type ICollider,
    type IGameObject,
    type IMaterial,
    type IMaterialTexture,
    type IScene,
} from '../../../types'
import { GameObject } from '../../GameObject'
import { renderer } from '../../globals'
import { Mesh } from '../../Mesh'
import { Transform } from '../../Transform'

// marker look: shaded like any mesh (dim green albedo) plus a fraction of
// the color as emission so gizmos stay visible in unlit corners — the
// LightGizmo recipe
const GIZMO_COLOR = [0.15, 0.75, 0.3] as const
const GIZMO_EMISSION = 0.35
const REVOLUTION_SEGMENTS = 14
const CAP_RINGS = 4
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
}

/** one 2D profile point of a surface of revolution: (y, radius) + (radial, axial) normal */
interface ProfilePoint {
    y: number
    r: number
    nx: number
    ny: number
}

/**
 * Debug markers for colliders: one emissive green mesh per Collider, shaped
 * to its exact dimensions (box/sphere/capsule/cylinder; convex hulls and
 * trimeshes get a small marker sphere at their offset). Markers are children
 * of the collider's body GameObject at the collider's local offset, so they
 * ride along with simulated motion for free. `Renderer.render` drives `sync`
 * every frame before the traversal; visibility comes from the profiler HUD's
 * "collider gizmos" checkbox (dev-only, like the light gizmos). Meshes and
 * their GPU buffers survive detach/re-attach toggling.
 */
export class PhysicsGizmo {
    static #parts = new WeakMap<ICollider, GizmoPart>()
    static #material?: IMaterial
    static #white?: IMaterialTexture
    static #black?: IMaterialTexture

    public static sync(scene: IScene, enabled: boolean) {
        for (const collider of scene.physics.colliders) {
            const parts = this.#parts.get(collider)

            if (enabled) {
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

        const part: GizmoPart = { marker, attached: false }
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

/** exact-dimension marker mesh for a collider's shape */
export function buildGizmoGeometry(collider: ICollider): GeneratedMesh {
    const { shape } = collider
    switch (shape.type) {
        case 'box':
            return createBoxMesh(
                shape.halfExtents[0]!,
                shape.halfExtents[1]!,
                shape.halfExtents[2]!
            )
        case 'sphere':
            return createRevolutionMesh(sphereProfile(shape.radius))
        case 'capsule':
            return createRevolutionMesh(
                capsuleProfile(shape.halfHeight, shape.radius)
            )
        case 'cylinder':
            return createRevolutionMesh(
                cylinderProfile(shape.halfHeight, shape.radius)
            )
        // hull/trimesh visualization would need hull extraction / raw triangle
        // data — a position marker keeps them visible without that machinery
        default:
            return createRevolutionMesh(
                sphereProfile(FALLBACK_MARKER_RADIUS, 6)
            )
    }
}

function sphereProfile(radius: number, rings = CAP_RINGS * 2): ProfilePoint[] {
    const profile: ProfilePoint[] = []
    for (let i = 0; i <= rings; i++) {
        const phi = (i / rings) * Math.PI
        profile.push({
            y: radius * Math.cos(phi),
            r: radius * Math.sin(phi),
            nx: Math.sin(phi),
            ny: Math.cos(phi),
        })
    }
    return profile
}

function capsuleProfile(halfHeight: number, radius: number): ProfilePoint[] {
    const profile: ProfilePoint[] = []
    // top cap: phi 0 → π/2, ending on the side at y = +halfHeight
    for (let i = 0; i <= CAP_RINGS; i++) {
        const phi = (i / CAP_RINGS) * (Math.PI / 2)
        profile.push({
            y: halfHeight + radius * Math.cos(phi),
            r: radius * Math.sin(phi),
            nx: Math.sin(phi),
            ny: Math.cos(phi),
        })
    }
    // bottom cap: phi π/2 → π, starting on the side at y = −halfHeight; the
    // strip between the two cap ends is the (radially-normaled) cylinder side
    for (let i = 1; i <= CAP_RINGS; i++) {
        const phi = Math.PI / 2 + (i / CAP_RINGS) * (Math.PI / 2)
        profile.push({
            y: -halfHeight + radius * Math.cos(phi),
            r: radius * Math.sin(phi),
            nx: Math.sin(phi),
            ny: Math.cos(phi),
        })
    }
    return profile
}

function cylinderProfile(halfHeight: number, radius: number): ProfilePoint[] {
    // flat caps + sharp rims via duplicated profile points with distinct normals
    return [
        { y: halfHeight, r: 0, nx: 0, ny: 1 },
        { y: halfHeight, r: radius, nx: 0, ny: 1 },
        { y: halfHeight, r: radius, nx: 1, ny: 0 },
        { y: -halfHeight, r: radius, nx: 1, ny: 0 },
        { y: -halfHeight, r: radius, nx: 0, ny: -1 },
        { y: -halfHeight, r: 0, nx: 0, ny: -1 },
    ]
}

/**
 * Surface of revolution around Y from a 2D profile, matching the geometry
 * pipeline's hardcoded vertex layout (float32x3 position/normal/tangent,
 * float32x2 uv, uint16 indices), CCW winding seen from outside.
 */
function createRevolutionMesh(
    profile: ProfilePoint[],
    segments = REVOLUTION_SEGMENTS
): GeneratedMesh {
    const positions: number[] = []
    const normals: number[] = []
    const tangents: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    const rings = profile.length - 1

    for (let ring = 0; ring <= rings; ring++) {
        const point = profile[ring]!
        for (let segment = 0; segment <= segments; segment++) {
            const theta = (segment / segments) * Math.PI * 2
            const cos = Math.cos(theta)
            const sin = Math.sin(theta)
            positions.push(point.r * cos, point.y, point.r * sin)
            normals.push(point.nx * cos, point.ny, point.nx * sin)
            tangents.push(-sin, 0, cos)
            uvs.push(segment / segments, ring / rings)
        }
    }
    for (let ring = 0; ring < rings; ring++) {
        for (let segment = 0; segment < segments; segment++) {
            const a = ring * (segments + 1) + segment
            const b = a + segments + 1
            indices.push(a, a + 1, b, a + 1, b + 1, b)
        }
    }

    return finalizeMesh(
        positions,
        normals,
        tangents,
        uvs,
        indices,
        (rings + 1) * (segments + 1)
    )
}

/** axis-aligned box, one quad per face (24 vertices), CCW from outside */
function createBoxMesh(hx: number, hy: number, hz: number): GeneratedMesh {
    const faces: Array<{
        normal: number[]
        tangent: number[]
        corners: number[][]
    }> = [
        {
            normal: [0, 0, 1],
            tangent: [1, 0, 0],
            corners: [
                [-hx, -hy, hz],
                [hx, -hy, hz],
                [hx, hy, hz],
                [-hx, hy, hz],
            ],
        },
        {
            normal: [0, 0, -1],
            tangent: [-1, 0, 0],
            corners: [
                [hx, -hy, -hz],
                [-hx, -hy, -hz],
                [-hx, hy, -hz],
                [hx, hy, -hz],
            ],
        },
        {
            normal: [1, 0, 0],
            tangent: [0, 0, -1],
            corners: [
                [hx, -hy, hz],
                [hx, -hy, -hz],
                [hx, hy, -hz],
                [hx, hy, hz],
            ],
        },
        {
            normal: [-1, 0, 0],
            tangent: [0, 0, 1],
            corners: [
                [-hx, -hy, -hz],
                [-hx, -hy, hz],
                [-hx, hy, hz],
                [-hx, hy, -hz],
            ],
        },
        {
            normal: [0, 1, 0],
            tangent: [1, 0, 0],
            corners: [
                [-hx, hy, hz],
                [hx, hy, hz],
                [hx, hy, -hz],
                [-hx, hy, -hz],
            ],
        },
        {
            normal: [0, -1, 0],
            tangent: [1, 0, 0],
            corners: [
                [-hx, -hy, -hz],
                [hx, -hy, -hz],
                [hx, -hy, hz],
                [-hx, -hy, hz],
            ],
        },
    ]

    const positions: number[] = []
    const normals: number[] = []
    const tangents: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    const quadUvs = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
    ]

    faces.forEach((face, faceIndex) => {
        face.corners.forEach((corner, cornerIndex) => {
            positions.push(corner[0]!, corner[1]!, corner[2]!)
            normals.push(face.normal[0]!, face.normal[1]!, face.normal[2]!)
            tangents.push(face.tangent[0]!, face.tangent[1]!, face.tangent[2]!)
            uvs.push(quadUvs[cornerIndex]![0]!, quadUvs[cornerIndex]![1]!)
        })
        const base = faceIndex * 4
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
    })

    return finalizeMesh(positions, normals, tangents, uvs, indices, 24)
}

function finalizeMesh(
    positions: number[],
    normals: number[],
    tangents: number[],
    uvs: number[],
    indices: number[],
    vertexCount: number
): GeneratedMesh {
    return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        tangents: new Float32Array(tangents),
        uvs: new Float32Array(uvs),
        indices: new Uint16Array(indices),
        vertexCount,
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
        if (!scene.bufferStorage.buffers.has(bufferId)) {
            scene.bufferStorage.buffers.set(
                bufferId,
                data.buffer as ArrayBuffer
            )
        }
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
