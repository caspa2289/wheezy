import {
    Collider,
    GameObject,
    Mesh,
    PhysicsLayer,
    RigidBody,
    Transform,
    renderer,
    type GLTFAccessor,
    type IGameObject,
    type IMaterial,
    type IMaterialTexture,
    type IScene,
} from '@wheezy/engine'
import { vec3, vec4 } from 'wgpu-matrix'

// the characters "stand" at CHARACTER_BASE_Y = -3.2 with their geometry
// dipping ~0.8 below it, so the floor's top surface sits at -4
const GROUND_TOP_Y = -4
const GROUND_HALF_EXTENTS = vec3.create(20, 0.1, 20)
const CRATE_HALF_EXTENT = 0.35
const CRATE_COLUMN = vec3.create(0.6, 0, 1.2)
const CRATE_FIRST_Y = -2.6
const CRATE_SPACING = 0.78
const CRATE_COUNT = 6
const SPHERE_RADIUS = 0.4
const SPHERE_POSITION = vec3.create(1.9, -1.5, 0.3)
// the ghost crate is DEBRIS-filtered against WORLD only, and the stack crates
// are DEFAULT members — so it falls straight through the stack onto the ground
// (the visible proof of layer filtering)
const GHOST_POSITION = vec3.create(0.6, 1.6, 1.2)
const CYLINDER_HALF_HEIGHT = 0.4
const CYLINDER_RADIUS = 0.35
const CYLINDER_POSITION = vec3.create(-1.4, -1.2, 0.8)

interface MeshAccessors {
    positions: GLTFAccessor
    indices: GLTFAccessor
    normals: GLTFAccessor
    uvs: GLTFAccessor
    tangents: GLTFAccessor
}

interface GeneratedMesh {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

/**
 * Physics sandbox for Demo1: a static ground slab, a column of dynamic crates
 * + a sphere that fall and stack on it, a cylinder, and a "ghost" crate whose
 * collision layers make it fall through the stack (DEBRIS membership, WORLD
 * filter) — the layer-filtering proof. Geometry and materials are procedural,
 * following the LightGizmo registration recipe (bufferStorage +
 * GLTFAccessor, hardcoded vertex layout, 1×1 solid-color textures).
 */
export function setupPhysicsCrates(scene: IScene) {
    const device = renderer.device

    const crateBox = registerGeometry(
        scene,
        'crate-box',
        createBoxMesh(CRATE_HALF_EXTENT, CRATE_HALF_EXTENT, CRATE_HALF_EXTENT)
    )
    const sphere = registerGeometry(
        scene,
        'sphere',
        createSphereMesh(SPHERE_RADIUS)
    )
    const cylinder = registerGeometry(
        scene,
        'cylinder',
        createCylinderMesh(CYLINDER_HALF_HEIGHT, CYLINDER_RADIUS)
    )
    const groundBox = registerGeometry(
        scene,
        'ground-box',
        createBoxMesh(
            GROUND_HALF_EXTENTS[0]!,
            GROUND_HALF_EXTENTS[1]!,
            GROUND_HALF_EXTENTS[2]!
        )
    )

    const crateMaterial = createMaterial(device, [0.85, 0.45, 0.12], 0.85)
    const ghostMaterial = createMaterial(device, [0.25, 0.75, 0.85], 0.7)
    const groundMaterial = createMaterial(device, [0.22, 0.24, 0.28], 0.95)

    // ground: visible slab + static body whose collider matches the mesh
    const ground = createBodyObject(
        scene,
        'physics ground',
        groundBox,
        groundMaterial,
        vec3.create(0, GROUND_TOP_Y - GROUND_HALF_EXTENTS[1]!, 0)
    )
    new RigidBody(ground, scene.physics, { type: 'static' })
    new Collider(ground, scene.physics, {
        shape: { type: 'box', halfExtents: GROUND_HALF_EXTENTS },
        layers: {
            membership: PhysicsLayer.WORLD,
            filter: PhysicsLayer.ALL,
        },
    })

    const crates: IGameObject[] = []
    for (let index = 0; index < CRATE_COUNT; index++) {
        const jitter = index % 2 === 0 ? 0.04 : -0.04
        const position = vec3.create(
            CRATE_COLUMN[0]! + jitter,
            CRATE_FIRST_Y + index * CRATE_SPACING,
            CRATE_COLUMN[2]!
        )
        const crate = createBodyObject(
            scene,
            `crate ${index}`,
            crateBox,
            crateMaterial,
            position
        )
        new RigidBody(crate, scene.physics)
        new Collider(crate, scene.physics, {
            shape: {
                type: 'box',
                halfExtents: vec3.create(
                    CRATE_HALF_EXTENT,
                    CRATE_HALF_EXTENT,
                    CRATE_HALF_EXTENT
                ),
            },
            // DEFAULT members only — the ghost crate's WORLD filter ignores
            // them, so it falls straight through the stack
            layers: {
                membership: PhysicsLayer.DEFAULT,
                filter: PhysicsLayer.ALL,
            },
        })
        crates.push(crate)
    }

    const ball = createBodyObject(
        scene,
        'physics sphere',
        sphere,
        crateMaterial,
        SPHERE_POSITION
    )
    new RigidBody(ball, scene.physics)
    new Collider(ball, scene.physics, {
        shape: { type: 'sphere', radius: SPHERE_RADIUS },
    })

    // ghost crate: DEBRIS member filtered against WORLD only — passes through
    // the DEFAULT-member stack and the sphere, lands on the WORLD ground
    const ghost = createBodyObject(
        scene,
        'ghost crate',
        crateBox,
        ghostMaterial,
        GHOST_POSITION
    )
    new RigidBody(ghost, scene.physics)
    new Collider(ghost, scene.physics, {
        shape: {
            type: 'box',
            halfExtents: vec3.create(
                CRATE_HALF_EXTENT,
                CRATE_HALF_EXTENT,
                CRATE_HALF_EXTENT
            ),
        },
        layers: {
            membership: PhysicsLayer.DEBRIS,
            filter: PhysicsLayer.WORLD,
        },
    })

    const cylinderBody = createBodyObject(
        scene,
        'physics cylinder',
        cylinder,
        crateMaterial,
        CYLINDER_POSITION
    )
    new RigidBody(cylinderBody, scene.physics)
    new Collider(cylinderBody, scene.physics, {
        shape: {
            type: 'cylinder',
            halfHeight: CYLINDER_HALF_HEIGHT,
            radius: CYLINDER_RADIUS,
        },
    })

    // contact-event counters for headless verification
    const stats = {
        enter: 0,
        stay: 0,
        exit: 0,
        lastEnter: [] as string[],
    }
    scene.physics.onCollisionEnter((event) => {
        stats.enter++
        stats.lastEnter = [event.a.name, event.b.name]
    })
    scene.physics.onCollisionStay(() => stats.stay++)
    scene.physics.onCollisionExit(() => stats.exit++)

    // dev-only hook so headless verification can sample body poses over
    // time through CDP (screenshots are off the table)
    ;(globalThis as Record<string, unknown>).__wheezyPhysicsDemo = {
        scene,
        ground,
        crates,
        ball,
        ghost,
        cylinder: cylinderBody,
        stats,
        /** downward ray above the stack — expects the top crate */
        raycastDown: () => {
            const hit = scene.physics.raycast(
                vec3.create(CRATE_COLUMN[0]!, 1.5, CRATE_COLUMN[2]!),
                vec3.create(0, -1, 0),
                10
            )
            return (
                hit && {
                    name: hit.gameObject.name,
                    toi: +hit.toi.toFixed(3),
                    pointY: +hit.point[1]!.toFixed(3),
                    normal: [
                        +hit.normal[0]!.toFixed(3),
                        +hit.normal[1]!.toFixed(3),
                        +hit.normal[2]!.toFixed(3),
                    ],
                }
            )
        },
    }
}

function createBodyObject(
    scene: IScene,
    name: string,
    accessors: MeshAccessors,
    material: IMaterial,
    position: ReturnType<typeof vec3.create>
): IGameObject {
    const gameObject = new GameObject()
    gameObject.name = name
    new Transform(gameObject)
    gameObject.transform.translate(position)
    scene.objectManager.addObject(gameObject, scene.root)
    new Mesh(
        gameObject,
        accessors.positions,
        accessors.indices,
        accessors.normals,
        accessors.uvs,
        accessors.tangents,
        material
    )
    return gameObject
}

/**
 * Axis-aligned box, one quad per face (24 vertices), CCW seen from outside,
 * tangents along each face's U axis — the geometry pipeline's hardcoded
 * vertex layout (float32x3 position/normal/tangent, float32x2 uv, uint16).
 */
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

    return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        tangents: new Float32Array(tangents),
        uvs: new Float32Array(uvs),
        indices: new Uint16Array(indices),
        vertexCount: 24,
    }
}

/** UV sphere with the radius baked in — same layout contract as the box */
function createSphereMesh(
    radius: number,
    rings = 10,
    segments = 14
): GeneratedMesh {
    const positions: number[] = []
    const normals: number[] = []
    const tangents: number[] = []
    const uvs: number[] = []
    const indices: number[] = []

    for (let ring = 0; ring <= rings; ring++) {
        const phi = (ring / rings) * Math.PI
        for (let segment = 0; segment <= segments; segment++) {
            const theta = (segment / segments) * Math.PI * 2
            const x = Math.sin(phi) * Math.cos(theta)
            const y = Math.cos(phi)
            const z = Math.sin(phi) * Math.sin(theta)
            positions.push(x * radius, y * radius, z * radius)
            normals.push(x, y, z)
            tangents.push(-Math.sin(theta), 0, Math.cos(theta))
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

    return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        tangents: new Float32Array(tangents),
        uvs: new Float32Array(uvs),
        indices: new Uint16Array(indices),
        vertexCount: (rings + 1) * (segments + 1),
    }
}

/** Y-axis cylinder with flat caps — same layout contract, CCW from outside */
function createCylinderMesh(
    halfHeight: number,
    radius: number,
    segments = 16
): GeneratedMesh {
    const positions: number[] = []
    const normals: number[] = []
    const tangents: number[] = []
    const uvs: number[] = []
    const indices: number[] = []

    // lateral surface: a top and a bottom rim vertex per segment boundary
    for (let y of [halfHeight, -halfHeight]) {
        for (let segment = 0; segment <= segments; segment++) {
            const theta = (segment / segments) * Math.PI * 2
            const cos = Math.cos(theta)
            const sin = Math.sin(theta)
            positions.push(radius * cos, y, radius * sin)
            normals.push(cos, 0, sin)
            tangents.push(-sin, 0, cos)
            uvs.push(segment / segments, y === halfHeight ? 0 : 1)
        }
    }
    for (let segment = 0; segment < segments; segment++) {
        const a = segment
        const b = segment + segments + 1
        indices.push(a, a + 1, b, a + 1, b + 1, b)
    }

    // flat caps with their own rims (normals differ from the side)
    const topCenter = 2 * (segments + 1)
    const bottomCenter = topCenter + 1 + (segments + 1)
    const caps: Array<[number, number, number]> = [
        [topCenter, halfHeight, 1],
        [bottomCenter, -halfHeight, -1],
    ]
    for (const [center, y, direction] of caps) {
        positions.push(0, y, 0)
        normals.push(0, direction, 0)
        tangents.push(1, 0, 0)
        uvs.push(0.5, 0.5)
        for (let segment = 0; segment <= segments; segment++) {
            const theta = (segment / segments) * Math.PI * 2
            const cos = Math.cos(theta)
            const sin = Math.sin(theta)
            positions.push(radius * cos, y, radius * sin)
            normals.push(0, direction, 0)
            tangents.push(1, 0, 0)
            uvs.push(cos * 0.5 + 0.5, sin * 0.5 + 0.5)
        }
        for (let segment = 0; segment < segments; segment++) {
            const rim = center + 1 + segment
            // CCW seen from the cap's outward side
            if (direction > 0) {
                indices.push(center, rim + 1, rim)
            } else {
                indices.push(center, rim, rim + 1)
            }
        }
    }

    return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        tangents: new Float32Array(tangents),
        uvs: new Float32Array(uvs),
        indices: new Uint16Array(indices),
        vertexCount: 2 * (segments + 1) + 2 * (segments + 2),
    }
}

function registerGeometry(
    scene: IScene,
    id: string,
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
        const bufferId = `wheezy-physics-demo-${id}-${attribute}`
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

let sharedWhite: IMaterialTexture | undefined
let sharedBlack: IMaterialTexture | undefined
let sharedSampler: GPUSampler | undefined

function createMaterial(
    device: GPUDevice,
    rgb: [number, number, number],
    roughness: number
): IMaterial {
    sharedSampler ??= device.createSampler({
        magFilter: 'nearest',
        minFilter: 'nearest',
    })
    sharedWhite ??= {
        view: createSolidTexture(device, [255, 255, 255, 255]),
        sampler: sharedSampler,
    }
    // emission only comes from the emissive TEXTURE — black keeps the
    // material purely lit by the scene
    sharedBlack ??= {
        view: createSolidTexture(device, [0, 0, 0, 255]),
        sampler: sharedSampler,
    }

    return {
        name: 'physics demo material',
        baseColorFactor: vec4.create(rgb[0], rgb[1], rgb[2], 1),
        metallicFactor: 0,
        roughnessFactor: roughness,
        emissiveFactor: vec3.create(0, 0, 0),
        baseColorTexture: sharedWhite,
        metallicRoughnessTexture: sharedWhite,
        normalTexture: sharedWhite,
        occlusionTexture: sharedWhite,
        emissiveTexture: sharedBlack,
    }
}

function createSolidTexture(device: GPUDevice, rgba: number[]): GPUTextureView {
    const texture = device.createTexture({
        label: 'physics demo texture',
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
