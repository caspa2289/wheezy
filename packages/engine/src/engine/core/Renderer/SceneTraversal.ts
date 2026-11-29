import { mat4, vec3, type Mat4, type Vec3 } from 'wgpu-matrix'
import { EntityTypes, type IMesh, type IScene } from '../../types'
import { type SceneNodeContent } from '../../types/core/SceneTree'
import { type BindGroupLayouts } from './BindGroupLayouts'
import { type MeshGpuData } from './MeshGpuData'
import { type SkinningUploader } from './SkinningUploader'
import { type StagingBuffers } from './StagingBuffers'
import {
    MAX_SCENE_NODES,
    NODE_INDEX_SLOT_SIZE,
    NODE_MATRICES_BUFFER_SIZE,
    NODE_MATRIX_SIZE,
    NODE_NORMAL_MATRICES_BUFFER_SIZE,
    NODE_NORMAL_MATRIX_SIZE,
} from './constants'

const IDENTITY_MATRIX = mat4.identity()
const createPlanes = () => Array.from({ length: 6 }, () => new Float32Array(4))

/**
 * Scene-graph walk: computes each node's world matrix into the shared
 * node-matrices staging buffer (one `queue.writeBuffer` per frame), assigns
 * node slots to the mesh render-data entries and fills the sorted draw lists
 * (geometry + shadow casters).
 *
 * Node matrices reach the shaders through a single storage buffer; each draw
 * selects its slot with a dynamic offset into a uniform index buffer (slot i
 * holds the value i) — the same mechanism the shadow pass uses for caster
 * indices. The traversal itself is closure-free: plain `for` loops, a
 * per-depth matrix pool and reused comparators.
 */
export interface DrawBatch {
    meshes: IMesh[]
    index: number
    base: number
}

export class SceneTraversal {
    /** static: binds the node index buffer (dynamic offset) + the matrix storage */
    readonly nodeParamsBindGroup: GPUBindGroup
    readonly batchNodeParamsBindGroup: GPUBindGroup
    readonly drawBatches: DrawBatch[] = []
    batchCount = 0
    /** sorted by material — geometry pass */
    readonly drawMeshes: IMesh[] = []
    /** sorted by shadow pipeline — shadow pass (meshes with castShadow) */
    readonly shadowCasters: IMesh[] = []

    #device: GPUDevice
    #staging: StagingBuffers
    #skinning: SkinningUploader
    #nodeMatricesBuffer: GPUBuffer
    #normalMatricesBuffer: GPUBuffer
    #nodeCount = 0
    #normalNodeCount = 0
    #scene!: IScene
    #matrixPool: Mat4[] = []
    #cameraPlanes = createPlanes()
    #shadowPlanes = createPlanes()
    #scratchBoundsCenter = vec3.create()
    #scratchNormalMatrix = mat4.create()
    #batchMap = new Map<string, DrawBatch>()
    #batchSlots = new Uint32Array(MAX_SCENE_NODES * (NODE_INDEX_SLOT_SIZE / 4))
    #drawNodeIndices = new Uint32Array(MAX_SCENE_NODES)
    #previousDrawNodeIndices = new Uint32Array(MAX_SCENE_NODES)
    #batchIndexBuffer: GPUBuffer
    #drawNodeIndicesBuffer: GPUBuffer
    #overflowWarned = false

    #geometryComparator = (a: IMesh, b: IMesh) => {
        const data = this.#scene.meshRenderDataStorage.data
        return (
            (data.get(a.id)?.materialSortId ?? 0) -
            (data.get(b.id)?.materialSortId ?? 0)
        )
    }

    #shadowComparator = (a: IMesh, b: IMesh) => {
        const data = this.#scene.meshRenderDataStorage.data
        return (
            (data.get(a.id)?.shadowPipelineSortId ?? 0) -
            (data.get(b.id)?.shadowPipelineSortId ?? 0)
        )
    }

    constructor(
        device: GPUDevice,
        layouts: BindGroupLayouts,
        staging: StagingBuffers,
        skinning: SkinningUploader
    ) {
        this.#device = device
        this.#staging = staging
        this.#skinning = skinning

        this.#nodeMatricesBuffer = device.createBuffer({
            label: 'node matrices buffer',
            size: NODE_MATRICES_BUFFER_SIZE,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        })
        this.#normalMatricesBuffer = device.createBuffer({
            label: 'normal matrices buffer',
            size: NODE_NORMAL_MATRICES_BUFFER_SIZE,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        })

        // slot i of the index buffer holds the u32 value i; bound with a
        // dynamic offset (i × 256) per draw
        const nodeIndexBuffer = device.createBuffer({
            label: 'node index buffer',
            size: MAX_SCENE_NODES * NODE_INDEX_SLOT_SIZE,
            usage: GPUBufferUsage.UNIFORM,
            mappedAtCreation: true,
        })
        {
            const slots = new Uint32Array(nodeIndexBuffer.getMappedRange())
            for (let i = 0; i < MAX_SCENE_NODES; i++) {
                slots[(i * NODE_INDEX_SLOT_SIZE) / 4] = i
            }
            nodeIndexBuffer.unmap()
        }
        this.#batchIndexBuffer = device.createBuffer({
            label: 'batch index buffer',
            size: MAX_SCENE_NODES * NODE_INDEX_SLOT_SIZE,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })
        this.#drawNodeIndicesBuffer = device.createBuffer({
            label: 'draw node indices buffer',
            size: MAX_SCENE_NODES * 4,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        })

        this.nodeParamsBindGroup = device.createBindGroup({
            label: 'node params bind group',
            layout: layouts.nodeParams,
            entries: [
                {
                    binding: 0,
                    resource: {
                        buffer: nodeIndexBuffer,
                        offset: 0,
                        size: 4,
                    },
                },
                { binding: 1, resource: { buffer: this.#nodeMatricesBuffer } },
                {
                    binding: 2,
                    resource: { buffer: this.#normalMatricesBuffer },
                },
                {
                    binding: 3,
                    resource: { buffer: this.#drawNodeIndicesBuffer },
                },
            ],
        })
        this.batchNodeParamsBindGroup = device.createBindGroup({
            label: 'batch node params bind group',
            layout: layouts.nodeParams,
            entries: [
                {
                    binding: 0,
                    resource: {
                        buffer: this.#batchIndexBuffer,
                        offset: 0,
                        size: 4,
                    },
                },
                { binding: 1, resource: { buffer: this.#nodeMatricesBuffer } },
                {
                    binding: 2,
                    resource: { buffer: this.#normalMatricesBuffer },
                },
                {
                    binding: 3,
                    resource: { buffer: this.#drawNodeIndicesBuffer },
                },
            ],
        })
    }

    get nodeCount() {
        return this.#nodeCount
    }

    traverse(scene: IScene, meshGpuData: MeshGpuData, viewProjection: Mat4) {
        this.#scene = scene
        this.#nodeCount = 0
        this.#normalNodeCount = 0
        this.#setFrustum(viewProjection, this.#cameraPlanes)
        this.drawMeshes.length = 0
        this.shadowCasters.length = 0
        this.#skinning.beginFrame(scene)

        for (const node of scene.objectManager.sceneTree.nodes.values()) {
            this.#walk(node, IDENTITY_MATRIX, 0, meshGpuData)
        }

        if (this.#nodeCount > 0) {
            this.#device.queue.writeBuffer(
                this.#nodeMatricesBuffer,
                0,
                this.#staging.nodeMatrices,
                0,
                this.#nodeCount * NODE_MATRIX_SIZE
            )
            if (this.#normalNodeCount > 0) {
                this.#device.queue.writeBuffer(
                    this.#normalMatricesBuffer,
                    0,
                    this.#staging.normalMatrices,
                    0,
                    this.#normalNodeCount * NODE_NORMAL_MATRIX_SIZE
                )
            }
        }

        // sorted so setPipeline / material bind-group changes hoist out of the
        // per-mesh encode loops
        this.drawMeshes.sort(this.#geometryComparator)
        this.shadowCasters.sort(this.#shadowComparator)
        this.#buildBatches()
    }

    #buildBatches() {
        for (let i = 0; i < this.batchCount; i++) {
            this.drawBatches[i]!.meshes.length = 0
        }
        this.batchCount = 0
        this.#batchMap.clear()
        const data = this.#scene.meshRenderDataStorage.data
        for (const mesh of this.drawMeshes) {
            const key = data.get(mesh.id)!.batchKey
            let batch = this.#batchMap.get(key)
            if (!batch) {
                batch = this.drawBatches[this.batchCount]
                if (!batch) {
                    batch = { meshes: [], index: this.batchCount, base: -1 }
                    this.drawBatches.push(batch)
                }
                batch.index = this.batchCount
                this.batchCount++
                this.#batchMap.set(key, batch)
            }
            batch.meshes.push(mesh)
        }

        let drawCount = 0
        let indicesDirty = false
        for (let i = 0; i < this.batchCount; i++) {
            const batch = this.drawBatches[i]!
            if (batch.base !== drawCount) {
                batch.base = drawCount
                const slot = batch.index * (NODE_INDEX_SLOT_SIZE / 4)
                this.#batchSlots[slot] = drawCount
                this.#device.queue.writeBuffer(
                    this.#batchIndexBuffer,
                    batch.index * NODE_INDEX_SLOT_SIZE,
                    this.#batchSlots.buffer,
                    batch.index * NODE_INDEX_SLOT_SIZE,
                    4
                )
            }
            for (const mesh of batch.meshes) {
                const nodeIndex = data.get(mesh.id)!.nodeIndex
                this.#drawNodeIndices[drawCount] = nodeIndex
                if (this.#previousDrawNodeIndices[drawCount] !== nodeIndex) {
                    indicesDirty = true
                }
                this.#previousDrawNodeIndices[drawCount] = nodeIndex
                drawCount++
            }
        }
        if (indicesDirty) {
            this.#device.queue.writeBuffer(
                this.#drawNodeIndicesBuffer,
                0,
                this.#drawNodeIndices.buffer,
                0,
                drawCount * 4
            )
        }
    }

    #setFrustum(matrix: Mat4, planes: Float32Array[]) {
        for (let i = 0; i < 6; i++) {
            const column = i >> 1
            const sign = i % 2 === 0 ? 1 : -1
            const plane = planes[i]!
            plane[0] = matrix[3]! + sign * matrix[column]!
            plane[1] = matrix[7]! + sign * matrix[4 + column]!
            plane[2] = matrix[11]! + sign * matrix[8 + column]!
            plane[3] = matrix[15]! + sign * matrix[12 + column]!
            const inverseLength =
                1 / Math.max(1e-8, Math.hypot(plane[0]!, plane[1]!, plane[2]!))
            plane[0]! *= inverseLength
            plane[1]! *= inverseLength
            plane[2]! *= inverseLength
            plane[3]! *= inverseLength
        }
    }

    #visible(planes: Float32Array[], center: Vec3, radius: number): boolean {
        if (!Number.isFinite(radius)) {
            return true
        }
        for (const plane of planes) {
            const distance =
                plane[0]! * center[0]! +
                plane[1]! * center[1]! +
                plane[2]! * center[2]! +
                plane[3]!
            if (distance < -radius) {
                return false
            }
        }
        return true
    }

    #updateBounds(mesh: IMesh, matrix: Mat4, nodeIndex: number) {
        const entry = this.#scene.meshRenderDataStorage.data.get(mesh.id)!
        entry.nodeIndex = nodeIndex
        const min = mesh.positions.min
        const max = mesh.positions.max
        if (!min || !max || mesh.skin || mesh.morphTargets) {
            entry.worldRadius = Number.NaN
            return
        }
        const center = this.#scratchBoundsCenter
        vec3.set(
            (min[0]! + max[0]!) * 0.5,
            (min[1]! + max[1]!) * 0.5,
            (min[2]! + max[2]!) * 0.5,
            center
        )
        vec3.transformMat4(center, matrix, entry.worldCenter)
        const scale = Math.max(
            Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!),
            Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!),
            Math.hypot(matrix[8]!, matrix[9]!, matrix[10]!)
        )
        entry.worldRadius =
            Math.hypot(
                max[0]! - min[0]!,
                max[1]! - min[1]!,
                max[2]! - min[2]!
            ) *
            0.5 *
            scale
    }

    #writeNormalMatrix(matrix: Mat4, nodeIndex: number) {
        const normal = this.#scratchNormalMatrix
        const scaleX = Math.hypot(matrix[0]!, matrix[1]!, matrix[2]!)
        const scaleY = Math.hypot(matrix[4]!, matrix[5]!, matrix[6]!)
        const scaleZ = Math.hypot(matrix[8]!, matrix[9]!, matrix[10]!)
        const rigid =
            Math.abs(scaleX - 1) < 1e-5 &&
            Math.abs(scaleY - 1) < 1e-5 &&
            Math.abs(scaleZ - 1) < 1e-5 &&
            Math.abs(
                matrix[0]! * matrix[4]! +
                    matrix[1]! * matrix[5]! +
                    matrix[2]! * matrix[6]!
            ) < 1e-5 &&
            Math.abs(
                matrix[0]! * matrix[8]! +
                    matrix[1]! * matrix[9]! +
                    matrix[2]! * matrix[10]!
            ) < 1e-5 &&
            Math.abs(
                matrix[4]! * matrix[8]! +
                    matrix[5]! * matrix[9]! +
                    matrix[6]! * matrix[10]!
            ) < 1e-5
        if (rigid) {
            mat4.copy(matrix, normal)
        } else {
            mat4.inverse(matrix, normal)
            mat4.transpose(normal, normal)
        }
        this.#normalNodeCount = Math.max(this.#normalNodeCount, nodeIndex + 1)
        const output = nodeIndex * 12
        for (let column = 0; column < 3; column++) {
            for (let row = 0; row < 3; row++) {
                this.#staging.normalMatricesFloats[output + column * 4 + row] =
                    normal[column * 4 + row]!
            }
        }
    }

    setShadowFrustum(viewProjection: Mat4) {
        this.#setFrustum(viewProjection, this.#shadowPlanes)
    }

    isShadowVisible(mesh: IMesh): boolean {
        const entry = this.#scene.meshRenderDataStorage.data.get(mesh.id)
        return entry
            ? this.#visible(
                  this.#shadowPlanes,
                  entry.worldCenter,
                  entry.worldRadius
              )
            : false
    }

    #walk(
        node: SceneNodeContent,
        parentMatrix: Mat4,
        depth: number,
        meshGpuData: MeshGpuData
    ) {
        const transform = node.gameObject.transform
        let nodeMatrix = parentMatrix
        let nodeIndex = -1

        if (this.#nodeCount < MAX_SCENE_NODES) {
            nodeIndex = this.#nodeCount++
            if (transform) {
                nodeMatrix = mat4.mul(
                    parentMatrix,
                    transform.matrix,
                    this.#matrixAt(depth)
                )
            }
            this.#staging.nodeMatricesFloats.set(
                nodeMatrix,
                (nodeIndex * NODE_MATRIX_SIZE) / 4
            )
            // joint nodes of registered skins need their slot for the
            // per-frame joint-palette build (no-op unless skins exist)
            this.#skinning.recordNodeIndex(node.gameObject.id, nodeIndex)
        } else if (!this.#overflowWarned) {
            this.#overflowWarned = true
            console.warn(
                `wheezy: scene graph exceeds ${MAX_SCENE_NODES} nodes — overflowing nodes are not drawn`
            )
        }

        if (nodeIndex >= 0) {
            let normalWritten = false
            for (const component of node.gameObject.components.values()) {
                if (component.type !== EntityTypes.mesh) {
                    continue
                }
                const mesh = component as IMesh
                if (!mesh.skin && !normalWritten) {
                    this.#writeNormalMatrix(nodeMatrix, nodeIndex)
                    normalWritten = true
                }
                if (!mesh.isPipelineBuilt) {
                    meshGpuData.buildRenderPipeline(mesh, this.#scene)
                }
                const entry = this.#scene.meshRenderDataStorage.data.get(
                    mesh.id
                )
                if (!entry) {
                    continue
                }
                this.#updateBounds(mesh, nodeMatrix, nodeIndex)
                if (mesh.skin || entry.morphBase >= 0) {
                    this.#skinning.collect(mesh, entry)
                }
                if (
                    this.#visible(
                        this.#cameraPlanes,
                        entry.worldCenter,
                        entry.worldRadius
                    )
                ) {
                    this.drawMeshes.push(mesh)
                }
                if (mesh.castShadow) {
                    this.shadowCasters.push(mesh)
                }
            }
        }

        const children = node.children
        if (children) {
            for (const child of children.values()) {
                this.#walk(child, nodeMatrix, depth + 1, meshGpuData)
            }
        }
    }

    #matrixAt(depth: number): Mat4 {
        let matrix = this.#matrixPool[depth]
        if (!matrix) {
            matrix = mat4.create()
            this.#matrixPool[depth] = matrix
        }
        return matrix
    }
}
