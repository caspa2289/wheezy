import { describe, expect, test } from 'bun:test'
import { Pipelines } from '../src/engine/core/Renderer/Pipelines'
import { type BindGroupLayouts } from '../src/engine/core/Renderer/BindGroupLayouts'
import { type RenderTargets } from '../src/engine/core/Renderer/RenderTargets'

const createPipelines = () => {
    const device = {
        createShaderModule: (descriptor: object) => ({ ...descriptor }),
        createRenderPipeline: (descriptor: object) => ({ ...descriptor }),
        createComputePipeline: (descriptor: object) => ({ ...descriptor }),
    } as unknown as GPUDevice
    const layouts = new Proxy(
        {},
        { get: (_target, property) => `layout:${String(property)}` }
    ) as BindGroupLayouts
    const targets = {
        swapChainFormat: 'bgra8unorm',
        depthTextureFormat: 'depth24plus',
    } as RenderTargets
    return new Pipelines(device, layouts, targets)
}

describe('geometry pipeline variants', () => {
    test('caches each output variant independently', () => {
        const pipelines = createPipelines()
        const deferred = pipelines.getGeometryPipeline(undefined, 'deferred')
        const unlit = pipelines.getGeometryPipeline(undefined, 'unlit')

        expect(pipelines.getGeometryPipeline(undefined, 'deferred')).toBe(
            deferred
        )
        expect(pipelines.getGeometryPipeline(undefined, 'unlit')).toBe(unlit)
        expect(unlit).not.toBe(deferred)
        expect(
            (deferred as unknown as GPURenderPipelineDescriptor).fragment
                ?.targets
        ).toHaveLength(4)
        expect(
            (unlit as unknown as GPURenderPipelineDescriptor).fragment?.targets
        ).toHaveLength(1)
        expect(
            (unlit as unknown as GPURenderPipelineDescriptor).fragment
                ?.entryPoint
        ).toBe('fragment_unlit')
    })

    test('keeps animation variants separate within each output mode', () => {
        const pipelines = createPipelines()
        const plain = pipelines.getGeometryPipeline(undefined, 'unlit')
        const morphed = pipelines.getGeometryPipeline(
            { skinning: false, morphCount: 2 },
            'unlit'
        )
        expect(morphed).not.toBe(plain)
        expect(
            pipelines.getGeometryPipeline(
                { skinning: false, morphCount: 2 },
                'unlit'
            )
        ).toBe(morphed)
        expect(pipelines.getGeometryPipeline(undefined, 'deferred')).not.toBe(
            plain
        )
    })
})
