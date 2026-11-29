import { Profiler } from '../Profiler'
import { type RenderStage } from './RenderPipeline'

/** Dynamic per-stage GPU timing with reusable resolve/readback storage. */
export class GpuTimer {
    readonly supported: boolean
    querySet?: GPUQuerySet

    #device: GPUDevice
    #queryCapacity = 0
    #resolveBuffer?: GPUBuffer
    #readbackBuffer?: GPUBuffer
    #readbackPending = false

    constructor(device: GPUDevice, supported: boolean) {
        this.#device = device
        this.supported = supported
    }

    ensureCapacity(stageCount: number): boolean {
        if (!this.supported || stageCount <= this.#queryCapacity) {
            return true
        }
        if (this.#readbackPending) {
            return false
        }
        const capacity = Math.max(8, 2 ** Math.ceil(Math.log2(stageCount)))
        this.querySet?.destroy()
        this.#resolveBuffer?.destroy()
        this.#readbackBuffer?.destroy()
        this.#queryCapacity = capacity
        const queryCount = capacity * 2
        this.querySet = this.#device.createQuerySet({
            label: 'profiler timestamp query set',
            type: 'timestamp',
            count: queryCount,
        })
        this.#resolveBuffer = this.#device.createBuffer({
            label: 'profiler timestamp resolve buffer',
            size: queryCount * 8,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
        this.#readbackBuffer = this.#device.createBuffer({
            label: 'profiler timestamp readback buffer',
            size: queryCount * 8,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        })
        return true
    }

    get canResolveThisFrame() {
        return this.supported && !this.#readbackPending
    }

    resolve(encoder: GPUCommandEncoder, queryCount: number) {
        encoder.resolveQuerySet(
            this.querySet!,
            0,
            queryCount,
            this.#resolveBuffer!,
            0
        )
        encoder.copyBufferToBuffer(
            this.#resolveBuffer!,
            0,
            this.#readbackBuffer!,
            0,
            queryCount * 8
        )
        this.#readbackPending = true
    }

    readTimestamps(stages: readonly RenderStage[]) {
        const readbackBuffer = this.#readbackBuffer!
        readbackBuffer
            .mapAsync(GPUMapMode.READ)
            .then(() => {
                const timestamps = new BigUint64Array(
                    readbackBuffer.getMappedRange()
                )
                for (let i = 0; i < stages.length; i++) {
                    const index = i * 2
                    const duration =
                        Number(timestamps[index + 1]! - timestamps[index]!) /
                        1e6
                    Profiler.sample(`gpu ${stages[i]!.id}`, duration)
                }
                readbackBuffer.unmap()
                this.#readbackPending = false
            })
            .catch(() => {
                this.#readbackPending = false
            })
    }
}
