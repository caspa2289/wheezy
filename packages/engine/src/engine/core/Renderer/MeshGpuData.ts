import { vec3 } from 'wgpu-matrix'
import {
    type GeometryPipelineVariant,
    type GLTFAccessor,
    type IMaterial,
    type IMesh,
    type IScene,
} from '../../types'
import { type IMeshRenderData } from '../../types/core/MeshRenderDataStorage'
import { type BindGroupLayouts } from './BindGroupLayouts'
import { type AnimPipelineOptions, type Pipelines } from './Pipelines'
import { type SkinningUploader } from './SkinningUploader'
import { MAX_MORPH_TARGETS } from './constants'

export const alignTo = (val: number, align: number) => {
    return Math.floor((val + align - 1) / align) * align
}

interface SharedBuffer {
    buffer: GPUBuffer
    references: number
}

interface SharedMaterial {
    params: GPUBuffer
    group: GPUBindGroup
    sortId: number
    references: number
}

interface GeometryState {
    options: AnimPipelineOptions
    baseBatchKey: string
}

/**
 * Per-mesh GPU data: uploads the glTF accessor buffers once (at pipeline
 * build) and encodes the per-draw state (vertex/index buffers, draw call).
 * Material bind groups get stable sort ids so the traversal can order the
 * draw list for hoisted state changes. Skinned/morph meshes also get their
 * anim-draw slot, skinParams bind group and pipeline variants here.
 */
export class MeshGpuData {
    #device: GPUDevice
    #layouts: BindGroupLayouts
    #pipelines: Pipelines
    #skinning: SkinningUploader
    #buffers = new WeakMap<ArrayBuffer, Map<string, SharedBuffer>>()
    #bufferOwners = new Map<GPUBuffer, { source: ArrayBuffer; key: string }>()
    #materials = new Map<IMaterial, SharedMaterial>()
    #objectIds = new WeakMap<object, number>()
    #nextObjectId = 1
    #nextMaterialSortId = 1
    #geometryVariant: GeometryPipelineVariant = 'deferred'
    #sceneVariants = new WeakMap<IScene, GeometryPipelineVariant>()
    #geometryStates = new WeakMap<IMeshRenderData, GeometryState>()

    constructor(
        device: GPUDevice,
        layouts: BindGroupLayouts,
        pipelines: Pipelines,
        skinning: SkinningUploader
    ) {
        this.#device = device
        this.#layouts = layouts
        this.#pipelines = pipelines
        this.#skinning = skinning
    }

    #createMeshBuffer(accessor: GLTFAccessor, scene: IScene) {
        const source = scene.bufferStorage.buffers.get(
            accessor.bufferId
        ) as ArrayBuffer
        const key = `${accessor.byteOffset}:${accessor.byteLength}:${accessor.usage}`
        let variants = this.#buffers.get(source)
        if (!variants) {
            variants = new Map()
            this.#buffers.set(source, variants)
        }
        const existing = variants.get(key)
        if (existing) {
            existing.references++
            return existing.buffer
        }

        const view = new Uint8Array(
            source,
            accessor.byteOffset,
            accessor.byteLength
        )
        const buffer = this.#device.createBuffer({
            size: alignTo(accessor.byteLength, 4),
            usage: accessor.usage,
            mappedAtCreation: true,
        })
        new Uint8Array(buffer.getMappedRange()).set(view)
        buffer.unmap()
        variants.set(key, { buffer, references: 1 })
        this.#bufferOwners.set(buffer, { source, key })
        return buffer
    }

    #releaseBuffer(buffer: GPUBuffer) {
        const owner = this.#bufferOwners.get(buffer)
        if (!owner) {
            return
        }
        const shared = this.#buffers.get(owner.source)?.get(owner.key)
        if (!shared || --shared.references > 0) {
            return
        }
        buffer.destroy()
        this.#bufferOwners.delete(buffer)
        this.#buffers.get(owner.source)?.delete(owner.key)
    }

    #createMaterialBindGroup(mesh: IMesh, materialParamsBuffer: GPUBuffer) {
        return this.#device.createBindGroup({
            label: 'material and sampler bindgroup',
            layout: this.#layouts.material,
            entries: [
                {
                    binding: 0,
                    resource: {
                        buffer: materialParamsBuffer,
                        size: 12 * 4,
                    },
                },
                {
                    binding: 1,
                    resource: mesh.material.baseColorTexture.view,
                },
                {
                    binding: 2,
                    resource: mesh.material?.metallicRoughnessTexture.view,
                },
                {
                    binding: 3,
                    resource: mesh.material?.normalTexture.view,
                },
                {
                    binding: 4,
                    resource: mesh.material?.occlusionTexture.view,
                },
                {
                    binding: 7,
                    resource: mesh.material?.emissiveTexture.view,
                },
                {
                    binding: 8,
                    resource: mesh.material.baseColorTexture.sampler,
                },
                {
                    binding: 9,
                    resource: mesh.material.metallicRoughnessTexture.sampler,
                },
                {
                    binding: 10,
                    resource: mesh.material.normalTexture.sampler,
                },
                {
                    binding: 11,
                    resource: mesh.material.occlusionTexture.sampler,
                },
                {
                    binding: 14,
                    resource: mesh.material?.emissiveTexture.sampler,
                },
            ],
        })
    }

    #objectId(object: object) {
        let id = this.#objectIds.get(object)
        if (!id) {
            id = this.#nextObjectId++
            this.#objectIds.set(object, id)
        }
        return id
    }

    #acquireMaterial(mesh: IMesh): SharedMaterial {
        const existing = this.#materials.get(mesh.material)
        if (existing) {
            existing.references++
            return existing
        }
        const params = this.#device.createBuffer({
            size: 12 * 4,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM,
            mappedAtCreation: true,
        })
        const floats = new Float32Array(params.getMappedRange())
        floats.set(mesh.material.baseColorFactor, 0)
        floats.set(mesh.material.emissiveFactor, 4)
        floats[7] = mesh.material.metallicFactor
        floats[8] = mesh.material.roughnessFactor
        params.unmap()
        const shared = {
            params,
            group: this.#createMaterialBindGroup(mesh, params),
            sortId: this.#nextMaterialSortId++,
            references: 1,
        }
        this.#materials.set(mesh.material, shared)
        return shared
    }

    #releaseMaterial(material: IMaterial) {
        const shared = this.#materials.get(material)
        if (!shared || --shared.references > 0) {
            return
        }
        shared.params.destroy()
        this.#materials.delete(material)
    }

    public buildRenderPipeline(mesh: IMesh, scene: IScene) {
        const sharedMaterial = this.#acquireMaterial(mesh)
        const materialParamsBuffer = sharedMaterial.params
        const materialBindGroup = sharedMaterial.group

        // skinning + morph registration: palette run, morph block and the
        // shared anim-draw slot carrying both base indices for this mesh.
        // Unskinned/unmorphed meshes still get dummy joints/weights buffers
        // and the dummy skinParams group — the shaders statically use those
        // bindings in every pipeline variant.
        let skinning = false
        if (mesh.skin && mesh.joints && mesh.weights) {
            if (mesh.skin.paletteOffset < 0) {
                this.#skinning.registerSkin(mesh.skin)
            }
            skinning = mesh.skin.paletteOffset >= 0
        }

        let morphCount = 0
        let morphBase = -1
        if (mesh.morphTargets && mesh.morphWeights) {
            morphBase = this.#skinning.allocateMorphBlock()
            if (morphBase >= 0) {
                morphCount = Math.min(
                    mesh.morphTargets.targetCount,
                    MAX_MORPH_TARGETS
                )
            }
        }

        let animSlotIndex = 0
        let skinParamsBindGroup: GPUBindGroup = this.#skinning.dummyBindGroup
        let jointsBuffer: GPUBuffer = this.#skinning.dummyJointsBuffer
        let weightsBuffer: GPUBuffer = this.#skinning.dummyWeightsBuffer
        // owned per-mesh GPU buffers (undefined when the dummies are bound) —
        // kept on the entry so releaseMesh can destroy exactly what this mesh
        // allocated
        let morphDeltasBuffer: GPUBuffer | undefined
        let morphParamsBuffer: GPUBuffer | undefined
        if (skinning || morphCount > 0) {
            const slot = this.#skinning.allocateDrawSlot(
                skinning ? mesh.skin!.paletteOffset : 0,
                morphBase >= 0 ? morphBase : 0
            )
            if (slot >= 0) {
                animSlotIndex = slot
                if (morphCount > 0) {
                    morphDeltasBuffer = this.#createMorphDeltasBuffer(
                        mesh,
                        scene
                    )
                    morphParamsBuffer = this.#skinning.createMeshParamsBuffer(
                        mesh.morphTargets!.vertexCount,
                        mesh.morphTargets!.targetCount
                    )
                }
                skinParamsBindGroup = this.#skinning.createMeshBindGroup(
                    morphDeltasBuffer ?? this.#skinning.dummyDeltasBuffer,
                    morphParamsBuffer ?? this.#skinning.dummyParamsBuffer
                )
                if (skinning) {
                    jointsBuffer = this.#createMeshBuffer(mesh.joints!, scene)
                    weightsBuffer = this.#createMeshBuffer(mesh.weights!, scene)
                }
            } else {
                skinning = false
                morphCount = 0
                morphBase = -1
            }
        }

        const animOptions: AnimPipelineOptions = {
            skinning,
            morphCount,
            joints: mesh.joints,
            weights: mesh.weights,
        }

        const shadowPipeline = this.#pipelines.getShadowPipeline(
            mesh.positions.elementType,
            mesh.positions.byteStride,
            animOptions
        )

        const geometryPipeline = this.#pipelines.getGeometryPipeline(
            animOptions,
            this.#geometryVariant
        )
        const meshDataEntry: IMeshRenderData = {
            material: mesh.material,
            batchKey: '',
            materialParamsBuffer,
            materialBindGroup,
            shadowRenderPipeline: shadowPipeline.pipeline,
            geometryPipeline,
            positionsBuffer: this.#createMeshBuffer(mesh.positions, scene),
            textureCoordinatesBuffer: this.#createMeshBuffer(
                mesh.textureCoordinates,
                scene
            ),
            normalsBuffer: this.#createMeshBuffer(mesh.normals, scene),
            tangentsBuffer: this.#createMeshBuffer(mesh.tangents, scene),
            indicesBuffer: this.#createMeshBuffer(mesh.indices, scene),
            jointsBuffer,
            weightsBuffer,
            skinParamsBindGroup,
            animSlotIndex,
            morphBase,
            morphDeltasBuffer,
            morphParamsBuffer,
            // assigned per frame by the scene traversal
            nodeIndex: 0,
            worldCenter: vec3.create(),
            worldRadius: Number.NaN,
            materialSortId: sharedMaterial.sortId,
            shadowPipelineSortId: shadowPipeline.sortId,
        }

        const baseBatchKey =
            skinning || morphCount > 0
                ? `unique:${mesh.id}`
                : [
                      sharedMaterial.sortId,
                      this.#objectId(geometryPipeline),
                      this.#objectId(meshDataEntry.positionsBuffer),
                      this.#objectId(meshDataEntry.textureCoordinatesBuffer),
                      this.#objectId(meshDataEntry.normalsBuffer),
                      this.#objectId(meshDataEntry.tangentsBuffer),
                      this.#objectId(meshDataEntry.indicesBuffer),
                  ].join(':')
        this.#geometryStates.set(meshDataEntry, {
            options: animOptions,
            baseBatchKey,
        })
        meshDataEntry.batchKey = `${baseBatchKey}:${this.#geometryVariant}`
        scene.meshRenderDataStorage.data.set(mesh.id, meshDataEntry)
        mesh.isPipelineBuilt = true
    }

    setGeometryVariant(scene: IScene, variant: GeometryPipelineVariant) {
        this.#geometryVariant = variant
        if (this.#sceneVariants.get(scene) === variant) {
            return
        }
        this.#sceneVariants.set(scene, variant)
        for (const entry of scene.meshRenderDataStorage.data.values()) {
            const state = this.#geometryStates.get(entry)
            if (!state) {
                continue
            }
            entry.geometryPipeline = this.#pipelines.getGeometryPipeline(
                state.options,
                variant
            )
            entry.batchKey = `${state.baseBatchKey}:${variant}`
        }
    }

    /**
     * Releases one mesh's GPU data (per-mesh buffers, anim-draw slot, morph
     * block) and drops its storage entry, so the mesh can be rebuilt later
     * (`isPipelineBuilt` resets). Shared dummies and pipeline-variant caches
     * are left alone. Called from `Scene.destroyGameObject`.
     */
    releaseMesh(scene: IScene, mesh: IMesh) {
        this.#releaseEntry(scene, mesh.id)
        mesh.isPipelineBuilt = false
    }

    /**
     * Re-uploads the shared material factors (base color, emission, metallic, roughness)
     * into the mesh's existing params buffer after the material object was
     * mutated in place. No-op when the mesh has no GPU entry yet.
     */
    updateMaterialParams(scene: IScene, mesh: IMesh) {
        const entry = scene.meshRenderDataStorage.data.get(mesh.id)
        if (!entry) {
            return
        }
        const params = new Float32Array(12)
        params.set(mesh.material.baseColorFactor, 0)
        params.set(mesh.material.emissiveFactor, 4)
        params[7] = mesh.material.metallicFactor
        params[8] = mesh.material.roughnessFactor
        this.#device.queue.writeBuffer(entry.materialParamsBuffer, 0, params)
    }

    /**
     * Releases every remaining mesh entry of a scene and frees its skins'
     * palette runs — the GPU half of `Scene.dispose`.
     */
    releaseScene(scene: IScene) {
        for (const meshId of [...scene.meshRenderDataStorage.data.keys()]) {
            this.#releaseEntry(scene, meshId)
        }
        this.#skinning.releaseSkins(scene.skins)
    }

    #releaseEntry(scene: IScene, meshId: string) {
        const entry = scene.meshRenderDataStorage.data.get(meshId)
        if (!entry) {
            return
        }
        this.#releaseBuffer(entry.positionsBuffer)
        this.#releaseBuffer(entry.indicesBuffer)
        this.#releaseBuffer(entry.textureCoordinatesBuffer)
        this.#releaseBuffer(entry.normalsBuffer)
        this.#releaseBuffer(entry.tangentsBuffer)
        this.#releaseMaterial(entry.material)
        // joints/weights point at the shared zero dummies for unskinned meshes
        if (entry.jointsBuffer !== this.#skinning.dummyJointsBuffer) {
            this.#releaseBuffer(entry.jointsBuffer)
        }
        if (entry.weightsBuffer !== this.#skinning.dummyWeightsBuffer) {
            this.#releaseBuffer(entry.weightsBuffer)
        }
        entry.morphDeltasBuffer?.destroy()
        entry.morphParamsBuffer?.destroy()
        this.#skinning.releaseDrawSlot(entry.animSlotIndex)
        this.#skinning.releaseMorphBlock(entry.morphBase)
        scene.meshRenderDataStorage.data.delete(meshId)
    }

    /**
     * Packs every morph target's POSITION and NORMAL deltas into one flat
     * f32 storage buffer: [all position deltas][all normal deltas], each
     * section targetCount × vertexCount × vec3 — the vertex shaders read it
     * by vertex pulling (WebGPU caps vertex buffers at 16 slots). Targets
     * without NORMAL deltas get zeros.
     */
    #createMorphDeltasBuffer(mesh: IMesh, scene: IScene) {
        const morph = mesh.morphTargets!
        const floatsPerSection = morph.targetCount * morph.vertexCount * 3
        const data = new Float32Array(floatsPerSection * 2)

        for (let t = 0; t < morph.targetCount; t++) {
            this.#copyAccessorVec3(
                morph.positions[t]!,
                scene,
                data,
                t * morph.vertexCount * 3
            )
            const normals = morph.normals[t]
            if (normals) {
                this.#copyAccessorVec3(
                    normals,
                    scene,
                    data,
                    floatsPerSection + t * morph.vertexCount * 3
                )
            }
        }

        const buffer = this.#device.createBuffer({
            label: 'morph deltas buffer',
            size: Math.max(alignTo(data.byteLength, 4), 16),
            usage: GPUBufferUsage.STORAGE,
            mappedAtCreation: true,
        })
        new Float32Array(buffer.getMappedRange()).set(data)
        buffer.unmap()
        return buffer
    }

    /** element-wise float3×count copy out of a (possibly strided) accessor */
    #copyAccessorVec3(
        accessor: GLTFAccessor,
        scene: IScene,
        dst: Float32Array,
        dstOffset: number
    ) {
        const source = scene.bufferStorage.buffers.get(
            accessor.bufferId
        ) as ArrayBuffer
        const view = new DataView(source)
        for (let i = 0; i < accessor.count; i++) {
            const base = accessor.byteOffset + i * accessor.byteStride
            const out = dstOffset + i * 3
            dst[out] = view.getFloat32(base, true)
            dst[out + 1] = view.getFloat32(base + 4, true)
            dst[out + 2] = view.getFloat32(base + 8, true)
        }
    }

    /** vertex/index buffers + draw; bind groups are set by the pass encoder */
    encodeMesh(
        mesh: IMesh,
        entry: IMeshRenderData,
        pass: GPURenderPassEncoder,
        instanceCount = 1
    ) {
        pass.setVertexBuffer(
            0,
            entry.positionsBuffer,
            0,
            mesh.positions.byteLength
        )
        pass.setVertexBuffer(
            1,
            entry.textureCoordinatesBuffer,
            0,
            mesh.textureCoordinates.byteLength
        )
        pass.setVertexBuffer(2, entry.normalsBuffer, 0, mesh.normals.byteLength)
        pass.setVertexBuffer(
            3,
            entry.tangentsBuffer,
            0,
            mesh.tangents.byteLength
        )
        // joints/weights are statically used by every variant — dummies for
        // unskinned meshes (out-of-range fetches read as zero)
        pass.setVertexBuffer(4, entry.jointsBuffer)
        pass.setVertexBuffer(5, entry.weightsBuffer)
        pass.setIndexBuffer(
            entry.indicesBuffer,
            mesh.indices.elementType as GPUIndexFormat,
            0,
            mesh.indices.byteLength
        )
        pass.drawIndexed(mesh.indices.count, instanceCount)
    }

    encodeMeshShadow(
        mesh: IMesh,
        entry: IMeshRenderData,
        pass: GPURenderPassEncoder
    ) {
        pass.setVertexBuffer(
            0,
            entry.positionsBuffer,
            0,
            mesh.positions.byteLength
        )
        // shadow pipelines carry the skin attributes at slots 1/2
        pass.setVertexBuffer(1, entry.jointsBuffer)
        pass.setVertexBuffer(2, entry.weightsBuffer)
        pass.setIndexBuffer(
            entry.indicesBuffer,
            mesh.indices.elementType as GPUIndexFormat,
            0,
            mesh.indices.byteLength
        )
        pass.drawIndexed(mesh.indices.count)
    }
}
