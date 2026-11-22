import {
    type GLTFAccessor,
    type IGameObject,
    type IMaterial,
    type IScene,
    GameObject,
    Mesh,
    renderer,
    Transform,
} from '@wheezy/engine'
import { vec3, vec4, type Vec3 } from 'wgpu-matrix'

/**
 * The editor's ground grid: flat line quads on the XZ plane at y = 0, built
 * with the engine's procedural-mesh recipe (attribute arrays into
 * `scene.bufferStorage` + `GLTFAccessor`s, self-contained 1×1-texture
 * emissive material — the LightGizmo pattern). Two parts: the minor grid
 * (dim, 1-unit spacing) and the center axes (brighter, along x = 0 / z = 0).
 * Markers never cast shadows and live under the `__editor` subtree.
 */

const EXTENT = 10
const STEP = 1
const LINE_WIDTH = 0.02
const GRID_EMISSION = 0.35
const MINOR_COLOR = vec3.create(0.32, 0.34, 0.38)
const AXIS_COLOR = vec3.create(0.5, 0.56, 0.64)

interface GridLine {
    /** 'x' = the line runs along the X axis (at z = at); 'z' likewise */
    axis: 'x' | 'z'
    at: number
}

interface LineGeometry {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

function collectLines(includeCenter: boolean): GridLine[] {
    const lines: GridLine[] = []
    for (let at = -EXTENT; at <= EXTENT; at += STEP) {
        if ((at === 0) !== includeCenter) {
            continue
        }
        lines.push({ axis: 'x', at })
        lines.push({ axis: 'z', at })
    }
    return lines
}

/**
 * One flat quad per line, wound CCW seen from +Y (front faces up; the
 * geometry pipeline culls back faces).
 */
function buildLineGeometry(lines: GridLine[]): LineGeometry {
    const vertexCount = lines.length * 4
    const positions = new Float32Array(vertexCount * 3)
    const normals = new Float32Array(vertexCount * 3)
    const tangents = new Float32Array(vertexCount * 3)
    const uvs = new Float32Array(vertexCount * 2)
    const indices = new Uint16Array(lines.length * 6)
    const half = LINE_WIDTH / 2

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        const v = i * 4
        const quad: Array<[number, number, number]> =
            line.axis === 'x'
                ? [
                      [-EXTENT, 0, line.at + half],
                      [EXTENT, 0, line.at + half],
                      [EXTENT, 0, line.at - half],
                      [-EXTENT, 0, line.at - half],
                  ]
                : [
                      [line.at - half, 0, -EXTENT],
                      [line.at - half, 0, EXTENT],
                      [line.at + half, 0, EXTENT],
                      [line.at + half, 0, -EXTENT],
                  ]
        for (let j = 0; j < 4; j++) {
            const point = quad[j]!
            positions[(v + j) * 3] = point[0]
            positions[(v + j) * 3 + 1] = point[1]
            positions[(v + j) * 3 + 2] = point[2]
            normals[(v + j) * 3 + 1] = 1
            tangents[(v + j) * 3] = 1
            uvs[(v + j) * 2] = j === 1 || j === 2 ? 1 : 0
            uvs[(v + j) * 2 + 1] = j >= 2 ? 1 : 0
        }
        indices.set([v, v + 1, v + 2, v, v + 2, v + 3], i * 6)
    }
    return { positions, normals, tangents, uvs, indices, vertexCount }
}

function createSolidTexture(
    device: GPUDevice,
    rgba: number[]
): { view: GPUTextureView; texture: GPUTexture } {
    const texture = device.createTexture({
        label: 'editor grid texture',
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
    return { view: texture.createView(), texture }
}

export class EditorGrid {
    #scene: IScene
    #minor?: IGameObject
    #axes?: IGameObject
    #textures: GPUTexture[] = []

    constructor(scene: IScene) {
        this.#scene = scene
    }

    get attached() {
        return this.#minor !== undefined
    }

    attach(parent: IGameObject) {
        if (this.#minor) {
            return
        }
        this.#minor = this.#createPart(
            'minor',
            buildLineGeometry(collectLines(false)),
            MINOR_COLOR,
            parent
        )
        this.#axes = this.#createPart(
            'axes',
            buildLineGeometry(collectLines(true)),
            AXIS_COLOR,
            parent
        )
    }

    detach() {
        // destroyGameObject releases the mesh GPU data with the nodes
        if (this.#minor) {
            this.#scene.destroyGameObject(this.#minor)
        }
        if (this.#axes) {
            this.#scene.destroyGameObject(this.#axes)
        }
        this.#minor = undefined
        this.#axes = undefined
    }

    #createPart(
        name: string,
        geometry: LineGeometry,
        color: Vec3,
        parent: IGameObject
    ): IGameObject {
        const register = (
            attribute: string,
            data: Float32Array | Uint16Array,
            byteStride: number,
            elementType: GLTFAccessor['elementType'],
            componentType: number,
            count: number,
            usage: GPUBufferUsageFlags
        ): GLTFAccessor => {
            const id = `wheezy-editor-grid-${name}-${attribute}`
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

        const go = new GameObject()
        go.name = `editor grid (${name})`
        new Transform(go)
        new Mesh(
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
            this.#createMaterial(color)
        ).castShadow = false
        this.#scene.objectManager.addObject(go, parent)
        return go
    }

    /**
     * Self-contained marker material (LightGizmo pattern): the grid color as
     * albedo (scene lights shade it once the scene has lights) plus an
     * emissive 1×1 texture floor so the grid is visible in an unlit scene.
     */
    #createMaterial(color: Vec3): IMaterial {
        const device = renderer.device
        const white = createSolidTexture(device, [255, 255, 255, 255])
        const emissive = createSolidTexture(device, [
            Math.round((color[0] ?? 0) * GRID_EMISSION * 255),
            Math.round((color[1] ?? 0) * GRID_EMISSION * 255),
            Math.round((color[2] ?? 0) * GRID_EMISSION * 255),
            255,
        ])
        this.#textures.push(white.texture, emissive.texture)
        const sampler = device.createSampler({
            magFilter: 'nearest',
            minFilter: 'nearest',
        })
        return {
            name: `editor grid material`,
            baseColorFactor: vec4.create(
                color[0] ?? 0,
                color[1] ?? 0,
                color[2] ?? 0,
                1
            ),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.clone(color),
            baseColorTexture: { view: white.view, sampler },
            metallicRoughnessTexture: { view: white.view, sampler },
            normalTexture: { view: white.view, sampler },
            occlusionTexture: { view: white.view, sampler },
            emissiveTexture: {
                view: emissive.view,
                sampler,
                texture: emissive.texture,
            },
        }
    }
}
