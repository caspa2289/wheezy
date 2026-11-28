import {
    type GLTFAccessor,
    type IGameObject,
    type IMaterial,
    type IMesh,
    type IScene,
    Mesh,
    renderer,
} from '@wheezy/engine'
import { type TPrimitiveKind } from './document/types'

export type { TPrimitiveKind }

/**
 * Procedural editor primitives (cube/sphere/plane/capsule) — content meshes
 * for the Create menu, built with the engine's procedural-mesh recipe
 * (attribute arrays into `scene.bufferStorage` + `GLTFAccessor`s matching the
 * hardcoded vertex layout, CCW winding). Geometry and the shared material are
 * cached per scene; each node gets independent material factors over shared
 * textures owned by the scene-registered base material.
 *
 * Canonical sizes (unit-scale, centered on the node origin; scale via the
 * node transform): cube 1×1×1, sphere r=0.5, plane 1×1 on XZ at y=0
 * (double-sided), capsule r=0.25 with a 1.0 cylinder section (±0.5) +
 * hemispherical caps (Y axis).
 */

export const PRIMITIVE_KINDS: TPrimitiveKind[] = [
    'cube',
    'sphere',
    'plane',
    'capsule',
]

export interface IPrimitiveGeometry {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

interface MeshAccessors {
    positions: GLTFAccessor
    indices: GLTFAccessor
    normals: GLTFAccessor
    uvs: GLTFAccessor
    tangents: GLTFAccessor
}

const SPHERE_SECTORS = 24
const SPHERE_RINGS = 16

class MeshBuilder {
    positions: number[] = []
    normals: number[] = []
    tangents: number[] = []
    uvs: number[] = []
    indices: number[] = []

    vertex(
        position: [number, number, number],
        normal: [number, number, number],
        tangent: [number, number, number],
        uv: [number, number]
    ): number {
        this.positions.push(...position)
        this.normals.push(...normal)
        this.tangents.push(...tangent)
        this.uvs.push(...uv)
        return this.positions.length / 3 - 1
    }

    /** a, b, c, d in CCW order seen from the front face */
    quad(a: number, b: number, c: number, d: number) {
        this.indices.push(a, b, c, a, c, d)
    }

    triangle(a: number, b: number, c: number) {
        this.indices.push(a, b, c)
    }

    build(): IPrimitiveGeometry {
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

function buildCube(): IPrimitiveGeometry {
    const builder = new MeshBuilder()
    type Face = {
        corners: Array<[number, number, number]>
        normal: [number, number, number]
        tangent: [number, number, number]
    }
    // corners in CCW order seen from outside (verified via cross products)
    const faces: Face[] = [
        {
            corners: [
                [0.5, -0.5, 0.5],
                [0.5, -0.5, -0.5],
                [0.5, 0.5, -0.5],
                [0.5, 0.5, 0.5],
            ],
            normal: [1, 0, 0],
            tangent: [0, 0, -1],
        },
        {
            corners: [
                [-0.5, -0.5, -0.5],
                [-0.5, -0.5, 0.5],
                [-0.5, 0.5, 0.5],
                [-0.5, 0.5, -0.5],
            ],
            normal: [-1, 0, 0],
            tangent: [0, 0, 1],
        },
        {
            corners: [
                [-0.5, 0.5, 0.5],
                [0.5, 0.5, 0.5],
                [0.5, 0.5, -0.5],
                [-0.5, 0.5, -0.5],
            ],
            normal: [0, 1, 0],
            tangent: [1, 0, 0],
        },
        {
            corners: [
                [-0.5, -0.5, -0.5],
                [0.5, -0.5, -0.5],
                [0.5, -0.5, 0.5],
                [-0.5, -0.5, 0.5],
            ],
            normal: [0, -1, 0],
            tangent: [1, 0, 0],
        },
        {
            corners: [
                [-0.5, -0.5, 0.5],
                [0.5, -0.5, 0.5],
                [0.5, 0.5, 0.5],
                [-0.5, 0.5, 0.5],
            ],
            normal: [0, 0, 1],
            tangent: [1, 0, 0],
        },
        {
            corners: [
                [0.5, -0.5, -0.5],
                [-0.5, -0.5, -0.5],
                [-0.5, 0.5, -0.5],
                [0.5, 0.5, -0.5],
            ],
            normal: [0, 0, -1],
            tangent: [-1, 0, 0],
        },
    ]
    const uvs: Array<[number, number]> = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
    ]
    for (const face of faces) {
        const a = builder.vertex(
            face.corners[0]!,
            face.normal,
            face.tangent,
            uvs[0]!
        )
        const b = builder.vertex(
            face.corners[1]!,
            face.normal,
            face.tangent,
            uvs[1]!
        )
        const c = builder.vertex(
            face.corners[2]!,
            face.normal,
            face.tangent,
            uvs[2]!
        )
        const d = builder.vertex(
            face.corners[3]!,
            face.normal,
            face.tangent,
            uvs[3]!
        )
        builder.quad(a, b, c, d)
    }
    return builder.build()
}

/**
 * UV sphere (Y up, radius 0.5). `stretchY` offsets the upper/lower
 * hemispheres apart to form a capsule's cylinder section (normals stay the
 * sphere normals — horizontal at the equator, exact on the caps).
 */
function buildSphere(stretchY = 0): IPrimitiveGeometry {
    const builder = new MeshBuilder()
    const radius = 0.5
    const grid: number[][] = []
    for (let ring = 0; ring <= SPHERE_RINGS; ring++) {
        const phi = (Math.PI * ring) / SPHERE_RINGS
        const row: number[] = []
        for (let sector = 0; sector <= SPHERE_SECTORS; sector++) {
            const theta = (2 * Math.PI * sector) / SPHERE_SECTORS
            const sinPhi = Math.sin(phi)
            const normal: [number, number, number] = [
                sinPhi * Math.cos(theta),
                Math.cos(phi),
                sinPhi * Math.sin(theta),
            ]
            const position: [number, number, number] = [
                normal[0] * radius,
                normal[1] * radius +
                    (normal[1] > 0 ? stretchY : normal[1] < 0 ? -stretchY : 0),
                normal[2] * radius,
            ]
            const tangent: [number, number, number] = [
                -Math.sin(theta),
                0,
                Math.cos(theta),
            ]
            row.push(
                builder.vertex(position, normal, tangent, [
                    sector / SPHERE_SECTORS,
                    ring / SPHERE_RINGS,
                ])
            )
        }
        grid.push(row)
    }
    for (let ring = 0; ring < SPHERE_RINGS; ring++) {
        for (let sector = 0; sector < SPHERE_SECTORS; sector++) {
            const a = grid[ring]![sector]!
            const b = grid[ring + 1]![sector]!
            const c = grid[ring + 1]![sector + 1]!
            const d = grid[ring]![sector + 1]!
            // outward winding (verified at the equator): (a, d, b), (d, c, b)
            builder.triangle(a, d, b)
            builder.triangle(d, c, b)
        }
    }
    return builder.build()
}

function buildPlane(): IPrimitiveGeometry {
    const builder = new MeshBuilder()
    // top face (+Y) and bottom face (-Y) so the plane reads from both sides
    const topNormal: [number, number, number] = [0, 1, 0]
    const bottomNormal: [number, number, number] = [0, -1, 0]
    const tangent: [number, number, number] = [1, 0, 0]
    const corners: Array<[number, number, number]> = [
        [-0.5, 0, 0.5],
        [0.5, 0, 0.5],
        [0.5, 0, -0.5],
        [-0.5, 0, -0.5],
    ]
    const uvs: Array<[number, number]> = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
    ]
    const top = corners.map((corner, i) =>
        builder.vertex(corner, topNormal, tangent, uvs[i]!)
    )
    builder.quad(top[0]!, top[1]!, top[2]!, top[3]!)
    const bottom = corners.map((corner, i) =>
        builder.vertex(corner, bottomNormal, tangent, uvs[i]!)
    )
    builder.quad(bottom[0]!, bottom[3]!, bottom[2]!, bottom[1]!)
    return builder.build()
}

export function createPrimitiveGeometry(
    kind: TPrimitiveKind
): IPrimitiveGeometry {
    switch (kind) {
        case 'cube':
            return buildCube()
        case 'sphere':
            return buildSphere()
        case 'plane':
            return buildPlane()
        case 'capsule':
            return buildSphere(0.5)
    }
}

// --- per-scene caches ---
const geometryCache = new WeakMap<IScene, Map<TPrimitiveKind, MeshAccessors>>()
const materialCache = new WeakMap<IScene, IMaterial>()

function createWhiteTexture(device: GPUDevice): {
    view: GPUTextureView
    sampler: GPUSampler
    texture: GPUTexture
} {
    const texture = device.createTexture({
        label: 'primitive default texture',
        size: [1, 1, 1],
        format: 'rgba8unorm',
        usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT,
    })
    device.queue.writeTexture(
        { texture },
        new Uint8Array([255, 255, 255, 255]),
        { bytesPerRow: 4 },
        [1, 1, 1]
    )
    return {
        view: texture.createView(),
        texture,
        sampler: device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
        }),
    }
}

function ensureMaterial(scene: IScene): IMaterial {
    const cached = materialCache.get(scene)
    if (cached) {
        return cached
    }
    const white = createWhiteTexture(renderer.device)
    const material: IMaterial = {
        name: 'wheezy-primitive',
        baseColorFactor: new Float32Array([0.8, 0.8, 0.82, 1]),
        metallicFactor: 0,
        roughnessFactor: 0.7,
        emissiveFactor: new Float32Array([0, 0, 0]),
        baseColorTexture: white,
        metallicRoughnessTexture: white,
        normalTexture: white,
        occlusionTexture: white,
        emissiveTexture: white,
    }
    // registered so Scene.dispose destroys the 1×1 texture with the storage
    scene.materialStorage.materials.set('wheezy-primitive', material)
    materialCache.set(scene, material)
    return material
}

function ensureGeometry(scene: IScene, kind: TPrimitiveKind): MeshAccessors {
    let byKind = geometryCache.get(scene)
    if (!byKind) {
        byKind = new Map()
        geometryCache.set(scene, byKind)
    }
    const cached = byKind.get(kind)
    if (cached) {
        return cached
    }

    const geometry = createPrimitiveGeometry(kind)
    const register = (
        attribute: string,
        data: Float32Array | Uint16Array,
        byteStride: number,
        elementType: GLTFAccessor['elementType'],
        componentType: number,
        count: number,
        usage: GPUBufferUsageFlags
    ): GLTFAccessor => {
        const id = `wheezy-primitive-${kind}-${attribute}`
        scene.bufferStorage.buffers.set(id, data.buffer as ArrayBuffer)
        return {
            byteStride,
            count,
            componentType,
            elementType,
            byteOffset: 0,
            byteLength: data.byteLength,
            bufferId: id,
            usage,
        }
    }

    const accessors: MeshAccessors = {
        positions: register(
            'positions',
            geometry.positions,
            12,
            'float32x3',
            5126,
            geometry.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        normals: register(
            'normals',
            geometry.normals,
            12,
            'float32x3',
            5126,
            geometry.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        tangents: register(
            'tangents',
            geometry.tangents,
            12,
            'float32x3',
            5126,
            geometry.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        uvs: register(
            'uvs',
            geometry.uvs,
            8,
            'float32x2',
            5126,
            geometry.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        indices: register(
            'indices',
            geometry.indices,
            2,
            'uint16',
            5123,
            geometry.indices.length,
            GPUBufferUsage.INDEX
        ),
    }
    // position bounds on the accessor: the editor's AABB paths (pick
    // proxies, fit-relative collider sizing, selection box) read
    // positions.min/.max and silently skip meshes that lack them
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < geometry.positions.length; i += 3) {
        for (let axis = 0; axis < 3; axis++) {
            const value = geometry.positions[i + axis]!
            if (value < min[axis]!) {
                min[axis] = value
            }
            if (value > max[axis]!) {
                max[axis] = value
            }
        }
    }
    accessors.positions.min = min
    accessors.positions.max = max
    byKind.set(kind, accessors)
    return accessors
}

/**
 * Attaches a primitive Mesh component to `node` (geometry and textures shared
 * per scene, editable material factors independent per node). Primitives cast
 * shadows — they are scene content, not gizmos.
 */
export function createPrimitiveMesh(
    node: IGameObject,
    scene: IScene,
    kind: TPrimitiveKind
): IMesh {
    const geometry = ensureGeometry(scene, kind)
    const shared = ensureMaterial(scene)
    const material: IMaterial = {
        ...shared,
        baseColorFactor: new Float32Array(shared.baseColorFactor),
        emissiveFactor: new Float32Array(shared.emissiveFactor),
    }
    return new Mesh(
        node,
        geometry.positions,
        geometry.indices,
        geometry.normals,
        geometry.uvs,
        geometry.tangents,
        material
    )
}
