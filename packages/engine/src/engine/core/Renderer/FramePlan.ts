import { type TAntiAliasing, type TRenderOutputSource } from '../../types'
import { type BindGroupLayouts } from './BindGroupLayouts'
import { type GpuTimer } from './GpuTimer'
import {
    createDeferredPipeline,
    type DeferredPassHandlers,
} from './PipelinePresets'
import { RenderPipeline, type RenderStage } from './RenderPipeline'
import { type RenderTargets } from './RenderTargets'
import { type StagingBuffers } from './StagingBuffers'
import { VIEW_PARAMS_BUFFER_SIZE } from './constants'

export type TPassKind =
    | 'geometry'
    | 'decal'
    | 'shadow'
    | 'culling'
    | 'lighting'
    | 'skybox'
    | 'post'
    | 'fxaa'

type PassDescriptor = GPURenderPassDescriptor | GPUComputePassDescriptor

/**
 * The resolved frame: ordered stage objects and the built-in pass descriptors.
 * Pipeline configuration is validated on mutation; workload filtering and
 * timestamp assignment reuse the resolved stage array each frame.
 */
export class FramePlan {
    queryCount = 0
    fxaaTimed = false

    readonly viewParamsBuffer: GPUBuffer
    readonly debugParamsBuffer: GPUBuffer
    readonly viewParamsBindGroup: GPUBindGroup

    geometryPassDescriptor!: GPURenderPassDescriptor
    unlitGeometryPassDescriptor!: GPURenderPassDescriptor
    decalPassDescriptor!: GPURenderPassDescriptor
    shadowPassDescriptor!: GPURenderPassDescriptor
    cullingPassDescriptor!: GPUComputePassDescriptor
    lightingPassDescriptor!: GPURenderPassDescriptor
    skyboxPassDescriptor!: GPURenderPassDescriptor
    postPassDescriptor!: GPURenderPassDescriptor
    fxaaPassDescriptor!: GPURenderPassDescriptor

    #device: GPUDevice
    #targets: RenderTargets
    #staging: StagingBuffers
    #gpuTimer: GpuTimer
    #profiling = true
    #antiAliasing: TAntiAliasing
    #pipeline: RenderPipeline
    #postAttachment!: GPURenderPassColorAttachment
    #fxaaAttachment!: GPURenderPassColorAttachment

    constructor(
        device: GPUDevice,
        targets: RenderTargets,
        layouts: BindGroupLayouts,
        staging: StagingBuffers,
        gpuTimer: GpuTimer,
        antiAliasing: TAntiAliasing,
        handlers: DeferredPassHandlers = {},
        pipeline?: RenderPipeline
    ) {
        this.#device = device
        this.#targets = targets
        this.#staging = staging
        this.#gpuTimer = gpuTimer
        this.#antiAliasing = antiAliasing
        this.#pipeline =
            pipeline ?? createDeferredPipeline(handlers, antiAliasing)

        this.viewParamsBuffer = device.createBuffer({
            label: 'view params buffer',
            size: VIEW_PARAMS_BUFFER_SIZE,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })

        this.debugParamsBuffer = device.createBuffer({
            label: 'debug params buffer',
            size: 8,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        })

        this.viewParamsBindGroup = device.createBindGroup({
            layout: layouts.uniforms,
            entries: [
                { binding: 0, resource: { buffer: this.viewParamsBuffer } },
                { binding: 1, resource: { buffer: this.debugParamsBuffer } },
            ],
        })

        this.rebuild(antiAliasing)
    }

    get pipeline() {
        return this.#pipeline
    }

    setPipeline(
        pipeline: RenderPipeline,
        options: { disposePrevious?: boolean } = {}
    ) {
        pipeline.compile()
        const previous = this.#pipeline
        this.#pipeline = pipeline
        if (previous !== pipeline && options.disposePrevious !== false) {
            previous.dispose()
        }
        this.rebuild(this.#antiAliasing)
    }

    #timestampWrites(beginIndex: number) {
        const querySet = this.#gpuTimer.querySet
        return this.#profiling && querySet
            ? {
                  querySet,
                  beginningOfPassWriteIndex: beginIndex,
                  endOfPassWriteIndex: beginIndex + 1,
              }
            : undefined
    }

    #descriptor(id: string): PassDescriptor | undefined {
        switch (id) {
            case 'geometry':
                return this.#pipeline.geometryVariant === 'unlit'
                    ? this.unlitGeometryPassDescriptor
                    : this.geometryPassDescriptor
            case 'decal':
                return this.decalPassDescriptor
            case 'shadow':
                return this.shadowPassDescriptor
            case 'culling':
                return this.cullingPassDescriptor
            case 'lighting':
                return this.lightingPassDescriptor
            case 'skybox':
                return this.skyboxPassDescriptor
            case 'tonemap':
            case 'present':
                return this.postPassDescriptor
            case 'fxaa':
                return this.fxaaPassDescriptor
            default:
                return undefined
        }
    }

    #assignTimestamps(stages: readonly RenderStage[]) {
        if (this.#profiling && !this.#gpuTimer.ensureCapacity(stages.length)) {
            for (const stage of stages) {
                const descriptor = this.#descriptor(stage.id)
                if (descriptor) descriptor.timestampWrites = undefined
            }
            this.queryCount = 0
            return
        }
        for (let i = 0; i < stages.length; i++) {
            const descriptor = this.#descriptor(stages[i]!.id)
            if (descriptor) {
                descriptor.timestampWrites = this.#timestampWrites(i * 2)
            }
        }
        this.queryCount = this.#profiling ? stages.length * 2 : 0
        this.fxaaTimed = stages.some((stage) => stage.id === 'fxaa')
    }

    rebuild(antiAliasing: TAntiAliasing) {
        this.#antiAliasing = antiAliasing
        const targets = this.#targets

        this.#postAttachment = {
            view: targets.postColor,
            loadOp: 'clear',
            clearValue: [0.0, 0.0, 0.0, 1.0],
            storeOp: 'store',
        }
        this.#fxaaAttachment = {
            view: null as unknown as GPUTextureView,
            loadOp: 'clear',
            clearValue: [0.0, 0.0, 0.0, 1.0],
            storeOp: 'store',
        }

        this.geometryPassDescriptor = {
            label: 'geometry pass descriptor',
            colorAttachments: [
                {
                    view: targets.albedo,
                    loadOp: 'clear',
                    clearValue: [0.0, 0.0, 0.0, 0.0],
                    storeOp: 'store',
                },
                {
                    view: targets.normal,
                    loadOp: 'clear',
                    clearValue: [0.0, 0.0, 0.0, 0.0],
                    storeOp: 'store',
                },
                {
                    view: targets.metallicRoughness,
                    loadOp: 'clear',
                    clearValue: [0.0, 0.0, 0.0, 0.0],
                    storeOp: 'store',
                },
                {
                    view: targets.emission,
                    loadOp: 'clear',
                    clearValue: [0.0, 0.0, 0.0, 0.0],
                    storeOp: 'store',
                },
            ],
            depthStencilAttachment: {
                view: targets.depth,
                depthLoadOp: 'clear',
                depthClearValue: 1.0,
                depthStoreOp: 'store',
            },
        }

        this.unlitGeometryPassDescriptor = {
            label: 'unlit geometry pass descriptor',
            colorAttachments: [
                {
                    view: targets.albedo,
                    loadOp: 'clear',
                    clearValue: [0.0, 0.0, 0.0, 0.0],
                    storeOp: 'store',
                },
            ],
            depthStencilAttachment: {
                view: targets.depth,
                depthLoadOp: 'clear',
                depthClearValue: 1.0,
                depthStoreOp: 'store',
            },
        }

        // Decals blend over the finished G-buffer, so every target loads what
        // the geometry pass stored. There is deliberately NO depth attachment:
        // the decal pass samples the depth texture to reconstruct world
        // positions, and a texture cannot be attached and sampled in one pass.
        this.decalPassDescriptor = {
            label: 'decal pass descriptor',
            colorAttachments: [
                { view: targets.albedo, loadOp: 'load', storeOp: 'store' },
                { view: targets.normal, loadOp: 'load', storeOp: 'store' },
                {
                    view: targets.metallicRoughness,
                    loadOp: 'load',
                    storeOp: 'store',
                },
                { view: targets.emission, loadOp: 'load', storeOp: 'store' },
            ],
        }

        this.shadowPassDescriptor = {
            label: 'shadow pass descriptor',
            colorAttachments: [],
            depthStencilAttachment: {
                view: this.#pipeline.has('lighting')
                    ? targets.shadowAtlasView
                    : (undefined as unknown as GPUTextureView),
                depthClearValue: 1.0,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
            },
        }

        this.cullingPassDescriptor = { label: 'light culling compute pass' }

        this.lightingPassDescriptor = {
            label: 'lighting pass descriptor',
            colorAttachments: [
                {
                    view: targets.litColor,
                    loadOp: 'clear',
                    clearValue: [0.0, 0.0, 0.0, 1.0],
                    storeOp: 'store',
                },
            ],
        }

        this.skyboxPassDescriptor = {
            label: 'skybox render pass',
            colorAttachments: [
                {
                    view: targets.litColor,
                    loadOp: 'load',
                    storeOp: 'store',
                },
            ],
            depthStencilAttachment: {
                view: targets.depth,
                depthLoadOp: 'load',
                depthStoreOp: 'store',
            },
        }

        this.postPassDescriptor = {
            label: 'post pass descriptor',
            colorAttachments: [this.#postAttachment],
        }

        this.fxaaPassDescriptor = {
            label: 'fxaa pass descriptor',
            colorAttachments: [this.#fxaaAttachment],
        }

        this.#pipeline.compile()
        this.#assignTimestamps(this.#pipeline.resolve({}).stages)
    }

    resolve(
        shadow: boolean,
        culling: boolean,
        decals = false
    ): readonly RenderStage[] {
        const stages = this.#pipeline.resolve({
            shadow,
            culling,
            decals,
        }).stages
        this.#assignTimestamps(stages)
        return stages
    }

    setProfiling(enabled: boolean) {
        if (this.#profiling === enabled) {
            return
        }
        this.#profiling = enabled
        this.#assignTimestamps(this.#pipeline.resolve({}).stages)
    }

    timestampWrites(index: number) {
        return this.#timestampWrites(index * 2)
    }

    setPostOutputView(view: GPUTextureView) {
        this.#postAttachment.view = view
    }

    setSwapchainView(view: GPUTextureView) {
        if (this.#pipeline.isEnabled('fxaa')) {
            this.#fxaaAttachment.view = view
        } else {
            this.#postAttachment.view = view
        }
    }

    setOutputSource(outputSource: TRenderOutputSource) {
        this.#staging.debugParamsView.setUint32(0, outputSource, true)
        this.#device.queue.writeBuffer(
            this.debugParamsBuffer,
            0,
            this.#staging.debugParams
        )
    }

    flushViewParams() {
        this.#device.queue.writeBuffer(
            this.viewParamsBuffer,
            0,
            this.#staging.viewParams
        )
    }
}
