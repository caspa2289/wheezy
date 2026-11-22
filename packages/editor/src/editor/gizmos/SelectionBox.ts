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
import { vec3, vec4, type Vec3 } from 'wgpu-matrix'
import { type IAabb } from '../picking/PickProxies'

/**
 * Selection highlight: a world-space wireframe box (12 thin cuboids) drawn
 * around the selected node's AABB, under the `__editor` subtree. Built with
 * the engine's procedural-mesh recipe; the geometry is rebuilt in place on
 * every selection/bounds change (the old mesh's GPU data is released via
 * `renderer.releaseMesh` first, and the storage buffer ids are simply
 * overwritten). Emissive accent material so it reads against any background.
 */

const SELECTION_COLOR = vec3.create(0.35, 0.65, 1)
const SELECTION_EMISSION = 0.9

interface FrameGeometry {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

function buildBoxFrame(min: Vec3, max: Vec3, thickness: number): FrameGeometry {
    const positions: number[] = []
    const normals: number[] = []
    const tangents: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    const half = thickness / 2

    const emitCuboid = (cMin: Vec3, cMax: Vec3) => {
        const base = positions.length / 3
        type Face = {
            corners: Array<[number, number, number]>
            normal: [number, number, number]
            tangent: [number, number, number]
        }
        const faces: Face[] = [
            {
                corners: [
                    [cMax[0]!, cMin[1]!, cMax[2]!],
                    [cMax[0]!, cMin[1]!, cMin[2]!],
                    [cMax[0]!, cMax[1]!, cMin[2]!],
                    [cMax[0]!, cMax[1]!, cMax[2]!],
                ],
                normal: [1, 0, 0],
                tangent: [0, 0, -1],
            },
            {
                corners: [
                    [cMin[0]!, cMin[1]!, cMin[2]!],
                    [cMin[0]!, cMin[1]!, cMax[2]!],
                    [cMin[0]!, cMax[1]!, cMax[2]!],
                    [cMin[0]!, cMax[1]!, cMin[2]!],
                ],
                normal: [-1, 0, 0],
                tangent: [0, 0, 1],
            },
            {
                corners: [
                    [cMin[0]!, cMax[1]!, cMax[2]!],
                    [cMax[0]!, cMax[1]!, cMax[2]!],
                    [cMax[0]!, cMax[1]!, cMin[2]!],
                    [cMin[0]!, cMax[1]!, cMin[2]!],
                ],
                normal: [0, 1, 0],
                tangent: [1, 0, 0],
            },
            {
                corners: [
                    [cMin[0]!, cMin[1]!, cMin[2]!],
                    [cMax[0]!, cMin[1]!, cMin[2]!],
                    [cMax[0]!, cMin[1]!, cMax[2]!],
                    [cMin[0]!, cMin[1]!, cMax[2]!],
                ],
                normal: [0, -1, 0],
                tangent: [1, 0, 0],
            },
            {
                corners: [
                    [cMin[0]!, cMin[1]!, cMax[2]!],
                    [cMax[0]!, cMin[1]!, cMax[2]!],
                    [cMax[0]!, cMax[1]!, cMax[2]!],
                    [cMin[0]!, cMax[1]!, cMax[2]!],
                ],
                normal: [0, 0, 1],
                tangent: [1, 0, 0],
            },
            {
                corners: [
                    [cMax[0]!, cMin[1]!, cMin[2]!],
                    [cMin[0]!, cMin[1]!, cMin[2]!],
                    [cMin[0]!, cMax[1]!, cMin[2]!],
                    [cMax[0]!, cMax[1]!, cMin[2]!],
                ],
                normal: [0, 0, -1],
                tangent: [-1, 0, 0],
            },
        ]
        const faceUvs: Array<[number, number]> = [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
        ]
        for (const face of faces) {
            const first = positions.length / 3
            for (let i = 0; i < 4; i++) {
                positions.push(...face.corners[i]!)
                normals.push(...face.normal)
                tangents.push(...face.tangent)
                uvs.push(...faceUvs[i]!)
            }
            indices.push(
                first,
                first + 1,
                first + 2,
                first,
                first + 2,
                first + 3
            )
        }
        void base
    }

    const x0 = min[0]! - half
    const x1 = max[0]! + half
    const y0 = min[1]! - half
    const y1 = max[1]! + half
    const z0 = min[2]! - half
    const z1 = max[2]! + half
    const t = thickness
    // 4 edges along X
    emitCuboid(vec3.create(x0, y0, z0), vec3.create(x1, y0 + t, z0 + t))
    emitCuboid(vec3.create(x0, y1 - t, z0), vec3.create(x1, y1, z0 + t))
    emitCuboid(vec3.create(x0, y0, z1 - t), vec3.create(x1, y0 + t, z1))
    emitCuboid(vec3.create(x0, y1 - t, z1 - t), vec3.create(x1, y1, z1))
    // 4 edges along Y
    emitCuboid(vec3.create(x0, y0, z0), vec3.create(x0 + t, y1, z0 + t))
    emitCuboid(vec3.create(x1 - t, y0, z0), vec3.create(x1, y1, z0 + t))
    emitCuboid(vec3.create(x0, y0, z1 - t), vec3.create(x0 + t, y1, z1))
    emitCuboid(vec3.create(x1 - t, y0, z1 - t), vec3.create(x1, y1, z1))
    // 4 edges along Z
    emitCuboid(vec3.create(x0, y0, z0), vec3.create(x0 + t, y0 + t, z1))
    emitCuboid(vec3.create(x1 - t, y0, z0), vec3.create(x1, y0 + t, z1))
    emitCuboid(vec3.create(x0, y1 - t, z0), vec3.create(x0 + t, y1, z1))
    emitCuboid(vec3.create(x1 - t, y1 - t, z0), vec3.create(x1, y1, z1))

    return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        tangents: new Float32Array(tangents),
        uvs: new Float32Array(uvs),
        indices: new Uint16Array(indices),
        vertexCount: positions.length / 3,
    }
}

export class SelectionBox {
    #scene: IScene
    #editorRoot: IGameObject
    #gameObject?: IGameObject
    #mesh?: IMesh
    #material?: IMaterial
    #textures: GPUTexture[] = []

    constructor(scene: IScene, editorRoot: IGameObject) {
        this.#scene = scene
        this.#editorRoot = editorRoot
    }

    get visible(): boolean {
        return this.#gameObject !== undefined
    }

    show(aabb: IAabb) {
        const size = vec3.sub(aabb.max, aabb.min, vec3.create())
        const diagonal = vec3.len(size)
        const thickness = Math.max(0.012, diagonal * 0.004)
        const geometry = buildBoxFrame(aabb.min, aabb.max, thickness)

        if (!this.#gameObject) {
            const go = new GameObject()
            go.name = 'editor selection'
            new Transform(go)
            this.#scene.objectManager.addObject(go, this.#editorRoot)
            this.#gameObject = go
        }
        this.#rebuildMesh(geometry)
    }

    hide() {
        if (!this.#gameObject) {
            return
        }
        this.#releaseMesh()
        this.#scene.destroyGameObject(this.#gameObject)
        this.#gameObject = undefined
        this.#mesh = undefined
    }

    #rebuildMesh(geometry: FrameGeometry) {
        const go = this.#gameObject!
        this.#releaseMesh()

        const register = (
            attribute: string,
            data: Float32Array | Uint16Array,
            byteStride: number,
            elementType: GLTFAccessor['elementType'],
            componentType: number,
            count: number,
            usage: GPUBufferUsageFlags
        ): GLTFAccessor => {
            const id = `wheezy-editor-selection-${attribute}`
            this.#scene.bufferStorage.buffers.set(
                id,
                data.buffer as ArrayBuffer
            )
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

        this.#mesh = new Mesh(
            go,
            register(
                'positions',
                geometry.positions,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            register(
                'indices',
                geometry.indices,
                2,
                'uint16',
                5123,
                geometry.indices.length,
                GPUBufferUsage.INDEX
            ),
            register(
                'normals',
                geometry.normals,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            register(
                'uvs',
                geometry.uvs,
                8,
                'float32x2',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            register(
                'tangents',
                geometry.tangents,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            (this.#material ??= this.#createMaterial())
        )
        this.#mesh.castShadow = false
    }

    #releaseMesh() {
        if (this.#mesh) {
            renderer.releaseMesh(this.#mesh, this.#scene)
            this.#mesh.destroy()
            this.#mesh = undefined
        }
    }

    #createMaterial(): IMaterial {
        const device = renderer.device
        const solid = (rgba: number[]) => {
            const texture = device.createTexture({
                label: 'selection box texture',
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
            Math.round(SELECTION_COLOR[0]! * SELECTION_EMISSION * 255),
            Math.round(SELECTION_COLOR[1]! * SELECTION_EMISSION * 255),
            Math.round(SELECTION_COLOR[2]! * SELECTION_EMISSION * 255),
            255,
        ])
        const sampler = device.createSampler({
            magFilter: 'nearest',
            minFilter: 'nearest',
        })
        return {
            name: 'editor selection material',
            baseColorFactor: vec4.create(
                SELECTION_COLOR[0]!,
                SELECTION_COLOR[1]!,
                SELECTION_COLOR[2]!,
                1
            ),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.clone(SELECTION_COLOR),
            baseColorTexture: { view: white, sampler },
            metallicRoughnessTexture: { view: white, sampler },
            normalTexture: { view: white, sampler },
            occlusionTexture: { view: white, sampler },
            emissiveTexture: { view: emissive, sampler },
        }
    }
}
