import { describe, expect, test } from 'bun:test'
import {
    FINAL_RENDER_RESOURCE,
    RenderPipeline,
    type RenderStage,
} from '../src/engine/core/Renderer/RenderPipeline'

const stage = (
    id: string,
    reads: string[] = [],
    writes: string[] = []
): RenderStage => ({ id, reads, writes })

const present = () => stage('present', ['scene.color'], [FINAL_RENDER_RESOURCE])

describe('render pipeline', () => {
    test('compiles stages in explicit order', () => {
        const pipeline = new RenderPipeline([
            stage('geometry', [], ['scene.color']),
            present(),
        ])

        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'present',
        ])
    })

    test('inserts relative to another stage and removes by id', () => {
        const pipeline = new RenderPipeline([
            stage('geometry', [], ['scene.color']),
            present(),
        ])
        pipeline.add(stage('fxaa', ['scene.color'], ['scene.aa']), {
            before: 'present',
        })
        pipeline.add(stage('grain', ['scene.aa'], ['scene.color']), {
            after: 'fxaa',
        })

        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'fxaa',
            'grain',
            'present',
        ])
        expect(pipeline.remove('fxaa')).toBe(true)
        expect(pipeline.remove('missing')).toBe(false)
        expect(pipeline.remove('grain')).toBe(true)
        expect(pipeline.compile().stages.map(({ id }) => id)).toEqual([
            'geometry',
            'present',
        ])
    })

    test('rejects duplicate stage ids and ambiguous insertion', () => {
        const pipeline = new RenderPipeline([
            stage('geometry', [], ['scene.color']),
            present(),
        ])
        expect(() => pipeline.add(stage('geometry'))).toThrow(
            'stage id "geometry" is already registered'
        )
        expect(() =>
            pipeline.add(stage('effect'), {
                before: 'geometry',
                after: 'present',
            })
        ).toThrow('specify either before or after')
        expect(() =>
            pipeline.add(stage('effect'), { before: 'missing' })
        ).toThrow('insertion anchor "missing" does not exist')
    })

    test('validates resources and final output', () => {
        expect(() =>
            new RenderPipeline([
                stage('lighting', ['gbuffer.albedo'], ['scene.color']),
                present(),
            ]).compile()
        ).toThrow(
            'stage "lighting" reads "gbuffer.albedo" before it is written'
        )

        expect(() =>
            new RenderPipeline([
                stage('geometry', [], ['scene.color']),
            ]).compile()
        ).toThrow(`pipeline must write "${FINAL_RENDER_RESOURCE}" exactly once`)

        expect(() =>
            new RenderPipeline([
                stage('geometry', [], ['scene.color']),
                present(),
                stage('overlay', [], [FINAL_RENDER_RESOURCE]),
            ]).compile()
        ).toThrow(`pipeline must write "${FINAL_RENDER_RESOURCE}" exactly once`)
    })

    test('revalidates when a producer is disabled or removed', () => {
        const geometry = stage('geometry', [], ['scene.color'])
        const pipeline = new RenderPipeline([geometry, present()])
        pipeline.compile()
        pipeline.setEnabled('geometry', false)
        expect(() => pipeline.compile()).toThrow(
            'stage "present" reads "scene.color" before it is written'
        )
        pipeline.setEnabled('geometry', true)
        expect(pipeline.compile().stages).toHaveLength(2)
        pipeline.remove('geometry')
        expect(() => pipeline.compile()).toThrow(
            'stage "present" reads "scene.color" before it is written'
        )
    })

    test('filters per-frame stages without replacing the resolved plan', () => {
        const optional = {
            ...stage('overlay', ['scene.color'], ['scene.color']),
            shouldRun: (frame: { overlay: boolean }) => frame.overlay,
        }
        const pipeline = new RenderPipeline([
            stage('geometry', [], ['scene.color']),
            optional,
            present(),
        ])
        const plan = pipeline.compile()
        const stages = plan.stages

        const visible = pipeline.resolve({ overlay: true })
        const visibleIds = visible.stages.map(({ id }) => id)
        const hidden = pipeline.resolve({ overlay: false })

        expect(visible).toBe(plan)
        expect(hidden).toBe(plan)
        expect(plan.stages).toBe(stages)
        expect(visibleIds).toEqual(['geometry', 'overlay', 'present'])
        expect(hidden.stages.map(({ id }) => id)).toEqual([
            'geometry',
            'present',
        ])
    })

    test('reuses an unchanged compiled plan and rebuilds after mutation', () => {
        const pipeline = new RenderPipeline([
            stage('geometry', [], ['scene.color']),
            present(),
        ])
        const initial = pipeline.compile()
        expect(pipeline.compile()).toBe(initial)
        pipeline.add(stage('fxaa', ['scene.color'], ['scene.color']), {
            before: 'present',
        })
        expect(pipeline.compile()).not.toBe(initial)
    })
})
