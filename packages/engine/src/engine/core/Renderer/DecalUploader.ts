import { mat4, vec3, type Mat4 } from 'wgpu-matrix'
import { type IDecal, type IDecalMaterial, type IScene } from '../../types'
import { writeDecalLocalMatrix } from '../Decal/decalMatrix'
import { type BindGroupLayouts } from './BindGroupLayouts'
import { type StagingBuffers } from './StagingBuffers'
import {
    createFrustumPlanes,
    extractFrustumPlanes,
    sphereInFrustum,
} from './frustum'
import {
    DECAL_INDEX_BUFFER_SIZE,
    DECAL_INDEX_SLOT_SIZE,
    DECAL_INSTANCE_FLOATS,
    DECAL_INSTANCE_STRIDE,
    DECAL_INSTANCES_BUFFER_SIZE,
    MAX_DECALS,
} from './constants'

const DEG_TO_RAD = Math.PI / 180

/**
 * Per-frame decal upload: resolves every decal's world box from its parent
 * node's scene-tree matrix, frustum-culls it, sorts by priority, and writes the
 * surviving instances into one storage buffer. Drawing selects an instance
 * through a dynamic offset into a slot buffer whose slot i holds the value i —
 * the same idiom the shadow pass uses for caster indices.
 *
 * The box basis is built here from the decal's local normal and roll;
 * `DecalSystem.toLocalPlacement` mirrors the same construction so a world-space
 * placement round-trips into the same orientation.
 */
export class DecalUploader {
    /** decals drawn this frame, in draw order (lowest priority first) */
    readonly frameDecals: IDecal[] = []
    frameCount = 0

    #device: GPUDevice
    #layouts: BindGroupLayouts
    #staging: StagingBuffers
    #instancesBuffer: GPUBuffer
    #indexBuffer: GPUBuffer
    #paramsBindGroup?: GPUBindGroup
    #depthView?: GPUTextureView
    #materials = new WeakMap<IDecalMaterial, GPUBindGroup>()
    #planes = createFrustumPlanes()
    #scratchParentWorld = mat4.identity() as Mat4
    #scratchLocal = mat4.identity() as Mat4
    #scratchInverse = mat4.identity() as Mat4
    #scratchCenter = vec3.create()
    #comparator = (a: IDecal, b: IDecal) => a.priority - b.priority

    constructor(
        device: GPUDevice,
        layouts: BindGroupLayouts,
        staging: StagingBuffers
    ) {
        this.#device = device
        this.#layouts = layouts
        this.#staging = staging

        this.#instancesBuffer = device.createBuffer({
            label: 'decal instances buffer',
            size: DECAL_INSTANCES_BUFFER_SIZE,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        })

        // slot i holds the u32 value i; bound with a dynamic offset per draw
        this.#indexBuffer = device.createBuffer({
            label: 'decal index buffer',
            size: DECAL_INDEX_BUFFER_SIZE,
            usage: GPUBufferUsage.UNIFORM,
            mappedAtCreation: true,
        })
        {
            const slots = new Uint32Array(this.#indexBuffer.getMappedRange())
            for (let i = 0; i < MAX_DECALS; i++) {
                slots[(i * DECAL_INDEX_SLOT_SIZE) / 4] = i
            }
            this.#indexBuffer.unmap()
        }
    }

    /**
     * Rebuilds the params bind group against a new G-buffer depth view. The
     * depth texture is viewport-sized, so `Renderer.resize` calls this after
     * recreating the targets.
     */
    rebindDepth(view: GPUTextureView) {
        if (this.#depthView === view && this.#paramsBindGroup) {
            return
        }
        this.#depthView = view
        this.#paramsBindGroup = this.#device.createBindGroup({
            label: 'decal params bind group',
            layout: this.#layouts.decalParams,
            entries: [
                {
                    binding: 0,
                    resource: {
                        buffer: this.#indexBuffer,
                        offset: 0,
                        size: 4,
                    },
                },
                { binding: 1, resource: { buffer: this.#instancesBuffer } },
                { binding: 2, resource: view },
            ],
        })
    }

    get paramsBindGroup(): GPUBindGroup {
        if (!this.#paramsBindGroup) {
            throw new Error(
                'wheezy decals: the depth view was never bound — Renderer.init must call rebindDepth'
            )
        }
        return this.#paramsBindGroup
    }

    /** one cached bind group per decal material (the MeshGpuData idiom) */
    materialBindGroup(material: IDecalMaterial): GPUBindGroup {
        let group = this.#materials.get(material)
        if (!group) {
            group = this.#device.createBindGroup({
                label: 'decal material bind group',
                layout: this.#layouts.decalMaterial,
                entries: [
                    { binding: 0, resource: material.baseColorTexture.view },
                    { binding: 1, resource: material.normalTexture.view },
                    {
                        binding: 2,
                        resource: material.metallicRoughnessTexture.view,
                    },
                    { binding: 3, resource: material.emissionTexture.view },
                    // every channel of a decal material shares one sampler
                    { binding: 4, resource: material.baseColorTexture.sampler },
                ],
            })
            this.#materials.set(material, group)
        }
        return group
    }

    update(scene: IScene, viewProjection: Mat4) {
        const frameDecals = this.frameDecals
        frameDecals.length = 0
        this.frameCount = 0

        const decals = scene.decals.decals
        if (decals.length === 0) {
            return
        }

        extractFrustumPlanes(viewProjection, this.#planes)
        const objectManager = scene.objectManager
        for (let i = 0; i < decals.length; i++) {
            const decal = decals[i]!
            if (!decal.alive) {
                continue
            }
            objectManager.resolveWorldMatrix(
                decal.parent,
                this.#scratchParentWorld
            )
            writeDecalLocalMatrix(
                decal.position,
                decal.normal,
                decal.roll,
                decal.size,
                this.#scratchLocal
            )
            const world = decal.worldMatrix
            mat4.multiply(this.#scratchParentWorld, this.#scratchLocal, world)

            // the box's circumscribed sphere: half-extent column norms
            const radius = Math.hypot(
                Math.hypot(world[0]!, world[1]!, world[2]!),
                Math.hypot(world[4]!, world[5]!, world[6]!),
                Math.hypot(world[8]!, world[9]!, world[10]!)
            )
            const center = this.#scratchCenter
            center[0] = world[12]!
            center[1] = world[13]!
            center[2] = world[14]!
            if (!sphereInFrustum(this.#planes, center, radius)) {
                continue
            }
            frameDecals.push(decal)
        }

        if (frameDecals.length === 0) {
            return
        }
        // stable sort: equal priorities keep registration order, so a later
        // decal paints over an earlier one
        frameDecals.sort(this.#comparator)
        this.frameCount = Math.min(frameDecals.length, MAX_DECALS)

        const floats = this.#staging.decalInstanceFloats
        const ints = this.#staging.decalInstanceInts
        for (let i = 0; i < this.frameCount; i++) {
            const decal = frameDecals[i]!
            const material = decal.material
            const world = decal.worldMatrix
            mat4.inverse(world, this.#scratchInverse)

            const base = i * DECAL_INSTANCE_FLOATS
            floats.set(this.#scratchInverse, base)
            floats.set(world, base + 16)
            floats.set(material.baseColorFactor, base + 32)
            floats[base + 36] = material.occlusion
            floats[base + 37] = material.roughness
            floats[base + 38] = material.metallic
            floats[base + 39] = 1
            floats.set(material.emissiveFactor, base + 40)
            floats[base + 43] = 1
            floats[base + 44] = decal.opacity * decal.fade
            floats[base + 45] = material.normalScale
            floats[base + 46] = Math.cos(decal.angleFade * DEG_TO_RAD)
            floats[base + 47] = 0
            ints[base + 48] = material.channels
            ints[base + 49] = 0
            ints[base + 50] = 0
            ints[base + 51] = 0
        }

        this.#device.queue.writeBuffer(
            this.#instancesBuffer,
            0,
            this.#staging.decalInstances,
            0,
            this.frameCount * DECAL_INSTANCE_STRIDE
        )
    }
}
