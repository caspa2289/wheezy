import { type GeometryPipelineVariant } from '../../types/core/Renderer'

export const FINAL_RENDER_RESOURCE = 'finalColor'

export type RenderResourceId = string
export interface RenderFrameContext {
    shadow?: boolean
    culling?: boolean
    device?: GPUDevice
    viewportWidth?: number
    viewportHeight?: number
    encodePass?: (id: string, encoder: GPUCommandEncoder) => void
    getResourceView?: (id: RenderResourceId) => GPUTextureView | undefined
    setResourceView?: (id: RenderResourceId, view: GPUTextureView) => void
    getResourceFormat?: (id: RenderResourceId) => GPUTextureFormat
    timestampWrites?: GPURenderPassTimestampWrites
    [key: string]: unknown
}

export interface RenderStage {
    readonly id: string
    readonly reads?: readonly RenderResourceId[]
    readonly writes?: readonly RenderResourceId[]
    enabled?: boolean
    shouldRun?(frame: RenderFrameContext): boolean
    encode?(encoder: GPUCommandEncoder, frame: RenderFrameContext): void
    dispose?(): void
}

export interface RenderStageInsertion {
    before?: string
    after?: string
}

export interface ResolvedRenderPipeline {
    readonly stages: readonly RenderStage[]
}

export class RenderPipeline {
    geometryVariant: GeometryPipelineVariant

    #definitions: RenderStage[] = []
    #enabledStages: RenderStage[] = []
    #plan?: ResolvedRenderPipeline
    #frameDepth = 0
    #pendingMutations: Array<() => void> = []

    constructor(
        stages: readonly RenderStage[] = [],
        options: { geometryVariant?: GeometryPipelineVariant } = {}
    ) {
        this.geometryVariant = options.geometryVariant ?? 'deferred'
        this.replace(stages)
    }

    #mutate(mutation: () => void) {
        if (this.#frameDepth > 0) {
            this.#pendingMutations.push(mutation)
        } else {
            mutation()
        }
    }

    beginFrame() {
        this.#frameDepth++
    }

    endFrame() {
        this.#frameDepth = Math.max(0, this.#frameDepth - 1)
        if (this.#frameDepth > 0 || this.#pendingMutations.length === 0) {
            return
        }
        const mutations = this.#pendingMutations.splice(0)
        for (const mutation of mutations) {
            mutation()
        }
    }

    has(id: string): boolean {
        return this.#definitions.some((stage) => stage.id === id)
    }

    isEnabled(id: string): boolean {
        const stage = this.#definitions.find((stage) => stage.id === id)
        return Boolean(stage && stage.enabled !== false)
    }

    replace(stages: readonly RenderStage[]) {
        this.#mutate(() => {
            const retained = new Set(stages)
            for (const stage of this.#definitions) {
                if (!retained.has(stage)) {
                    stage.dispose?.()
                }
            }
            this.#definitions = [...stages]
            this.#plan = undefined
        })
    }

    add(stage: RenderStage, insertion: RenderStageInsertion = {}) {
        if (insertion.before && insertion.after) {
            throw new Error('specify either before or after, not both')
        }
        if (this.#definitions.some(({ id }) => id === stage.id)) {
            throw new Error(`stage id "${stage.id}" is already registered`)
        }
        const anchor = insertion.before ?? insertion.after
        let index = this.#definitions.length
        if (anchor) {
            index = this.#definitions.findIndex(({ id }) => id === anchor)
            if (index < 0) {
                throw new Error(`insertion anchor "${anchor}" does not exist`)
            }
            if (insertion.after) {
                index++
            }
        }
        this.#mutate(() => {
            this.#definitions.splice(index, 0, stage)
            this.#plan = undefined
        })
    }

    remove(id: string): boolean {
        const removed = this.#definitions.find((stage) => stage.id === id)
        if (!removed) {
            return false
        }
        this.#mutate(() => {
            this.#definitions = this.#definitions.filter(
                (stage) => stage.id !== id
            )
            this.#plan = undefined
            removed.dispose?.()
        })
        return true
    }

    setEnabled(id: string, enabled: boolean) {
        const stage = this.#definitions.find((stage) => stage.id === id)
        if (!stage) {
            throw new Error(`stage "${id}" does not exist`)
        }
        if (stage.enabled === enabled) {
            return
        }
        this.#mutate(() => {
            stage.enabled = enabled
            this.#plan = undefined
        })
    }

    dispose() {
        for (const stage of this.#definitions) {
            stage.dispose?.()
        }
        this.#definitions = []
        this.#enabledStages = []
        this.#plan = undefined
    }

    compile(): ResolvedRenderPipeline {
        if (this.#plan) {
            const stages = this.#plan.stages as RenderStage[]
            stages.length = 0
            stages.push(...this.#enabledStages)
            return this.#plan
        }
        const ids = new Set<string>()
        const enabled = this.#definitions.filter(
            (stage) => stage.enabled !== false
        )
        const available = new Set<RenderResourceId>()
        let finalOutputCount = 0
        for (const stage of enabled) {
            if (ids.has(stage.id)) {
                throw new Error(`stage id "${stage.id}" is already registered`)
            }
            ids.add(stage.id)
            for (const resource of stage.reads ?? []) {
                if (!available.has(resource)) {
                    throw new Error(
                        `stage "${stage.id}" reads "${resource}" before it is written`
                    )
                }
            }
            for (const resource of stage.writes ?? []) {
                available.add(resource)
                if (resource === FINAL_RENDER_RESOURCE) {
                    finalOutputCount++
                }
            }
        }
        if (finalOutputCount !== 1) {
            throw new Error(
                `pipeline must write "${FINAL_RENDER_RESOURCE}" exactly once`
            )
        }
        this.#enabledStages = enabled
        this.#plan = { stages: [...enabled] }
        return this.#plan
    }

    resolve(frame: RenderFrameContext): ResolvedRenderPipeline {
        const plan = this.compile()
        const resolved = plan.stages as RenderStage[]
        resolved.length = 0
        for (const stage of this.#enabledStages) {
            if (stage.shouldRun?.(frame) ?? true) {
                resolved.push(stage)
            }
        }
        return plan
    }
}
