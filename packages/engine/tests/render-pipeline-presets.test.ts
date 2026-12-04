import { describe, expect, test } from 'bun:test'
import {
    createAlbedoPipeline,
    createDeferredPipeline,
} from '../src/engine/core/Renderer/PipelinePresets'
import {
    FINAL_RENDER_RESOURCE,
    type RenderStage,
} from '../src/engine/core/Renderer/RenderPipeline'

const encode = () => {}

describe('albedo render pipeline preset', () => {
    test('contains only unlit geometry and presentation by default', () => {
        const pipeline = createAlbedoPipeline()
        expect(pipeline.geometryVariant).toBe('unlit')
        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'present',
        ])
        expect(pipeline.compile().stages[0]?.writes).toEqual([
            'gbuffer.albedo',
            'depth',
        ])
    })

    test('can route raw albedo through FXAA without lighting or tonemapping', () => {
        const pipeline = createAlbedoPipeline({}, 'fxaa')
        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'present',
            'fxaa',
        ])
        expect(pipeline.compile().stages.map(({ id }) => id)).not.toContain(
            'lighting'
        )
        expect(pipeline.compile().stages.map(({ id }) => id)).not.toContain(
            'tonemap'
        )
    })
})

describe('deferred render pipeline preset', () => {
    test('matches the existing pass order', () => {
        const pipeline = createDeferredPipeline()
        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'decal',
            'shadow',
            'culling',
            'lighting',
            'skybox',
            'tonemap',
            'fxaa',
        ])
    })

    test('filters empty shadow and culling workloads', () => {
        const pipeline = createDeferredPipeline()
        expect(
            pipeline
                .resolve({ shadow: false, culling: false })
                .stages.map(({ id }) => id)
        ).toEqual(['geometry', 'lighting', 'skybox', 'tonemap', 'fxaa'])
        expect(
            pipeline
                .resolve({ shadow: true, culling: true })
                .stages.map(({ id }) => id)
        ).toContain('shadow')
    })

    test('routes the final output through tonemap when FXAA is disabled', () => {
        const pipeline = createDeferredPipeline()
        pipeline.setEnabled('fxaa', false)
        const stages = pipeline.compile().stages
        expect(stages.map(({ id }) => id)).not.toContain('fxaa')
        expect(stages.at(-1)?.writes).toEqual([FINAL_RENDER_RESOURCE])
        pipeline.setEnabled('fxaa', true)
        expect(pipeline.compile().stages.at(-1)?.id).toBe('fxaa')
    })

    test('supports inserting an effect without changing the default terminal stage', () => {
        const pipeline = createDeferredPipeline()
        pipeline.add(
            {
                id: 'damage-flash',
                reads: ['scene.hdr'],
                writes: ['scene.hdr'],
                encode,
            },
            { before: 'tonemap' }
        )
        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'decal',
            'shadow',
            'culling',
            'lighting',
            'skybox',
            'damage-flash',
            'tonemap',
            'fxaa',
        ])
    })

    test('runs the decal stage only for frames that actually have decals', () => {
        const pipeline = createDeferredPipeline()
        // decals rewrite the G-buffer in place, so they must sit between the
        // geometry pass and every consumer of it
        expect(pipeline.resolve({}).stages.map(({ id }) => id)).not.toContain(
            'decal'
        )
        const resolved = pipeline.resolve({ decals: true }).stages
        const ids = resolved.map(({ id }) => id)
        expect(ids).toContain('decal')
        expect(ids.indexOf('decal')).toBe(ids.indexOf('geometry') + 1)
        expect(ids.indexOf('decal')).toBeLessThan(ids.indexOf('lighting'))
        const decal = resolved[ids.indexOf('decal')]!
        expect(decal.writes).toEqual([
            'gbuffer.albedo',
            'gbuffer.normal',
            'gbuffer.metallicRoughness',
            'gbuffer.emission',
            'depth',
        ])
    })

    test('defers mutations requested while a frame is being encoded', () => {
        const pipeline = createDeferredPipeline()
        const effect: RenderStage = {
            id: 'damage-flash',
            reads: ['scene.hdr'],
            writes: ['scene.hdr'],
            encode: () => pipeline.remove('damage-flash'),
        }
        pipeline.add(effect, { before: 'tonemap' })
        const initial = pipeline.compile()
        pipeline.beginFrame()
        effect.encode!(null as unknown as GPUCommandEncoder, {})
        expect(pipeline.compile()).toBe(initial)
        expect(pipeline.compile().stages.map(({ id }) => id)).toContain(
            'damage-flash'
        )
        pipeline.endFrame()
        expect(pipeline.compile()).not.toBe(initial)
        expect(pipeline.compile().stages.map(({ id }) => id)).not.toContain(
            'damage-flash'
        )
    })

    test('disposes removed stages after the active frame', () => {
        const pipeline = createDeferredPipeline()
        let disposed = 0
        const effect: RenderStage = {
            id: 'damage-flash',
            reads: ['scene.hdr'],
            writes: ['scene.hdr'],
            dispose: () => disposed++,
        }
        pipeline.add(effect, { before: 'tonemap' })
        pipeline.beginFrame()
        pipeline.remove(effect.id)
        expect(disposed).toBe(0)
        pipeline.endFrame()
        expect(disposed).toBe(1)
    })

    test('replacing a pipeline disposes only stages that were removed', () => {
        const pipeline = createDeferredPipeline()
        let disposeEffect = 0
        let disposeOverlay = 0
        const effect: RenderStage = {
            id: 'damage-flash',
            reads: ['scene.hdr'],
            writes: ['scene.hdr'],
            dispose: () => disposeEffect++,
        }
        const overlay: RenderStage = {
            id: 'overlay',
            reads: ['scene.hdr'],
            writes: ['scene.hdr'],
            dispose: () => disposeOverlay++,
        }
        pipeline.add(effect, { before: 'tonemap' })
        pipeline.add(overlay, { before: 'tonemap' })
        const retained = pipeline.compile().stages
        pipeline.replace(retained.filter((stage) => stage.id !== effect.id))
        expect(disposeEffect).toBe(1)
        expect(disposeOverlay).toBe(0)
    })
})
