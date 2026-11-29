import { describe, expect, test } from 'bun:test'

describe('public render pipeline API', () => {
    test('exports presets, stage contracts, and the fullscreen helper', async () => {
        Object.assign(globalThis, { window: globalThis })
        const {
            createAlbedoPipeline,
            createDeferredPipeline,
            FINAL_RENDER_RESOURCE,
            FullscreenEffectStage,
            RenderPipeline,
        } = await import('../index')

        expect(createDeferredPipeline()).toBeInstanceOf(RenderPipeline)
        expect(createAlbedoPipeline().geometryVariant).toBe('unlit')
        const effect = new FullscreenEffectStage({
            id: 'public-effect',
            input: 'scene.hdr',
            output: 'scene.hdr',
            shader: `
                fn effect_main(uv: vec2f, color: vec4f) -> vec4f {
                    return color;
                }
            `,
        })
        expect(effect.reads).toEqual(['scene.hdr'])
        expect(effect.writes).toEqual(['scene.hdr'])
        expect(FINAL_RENDER_RESOURCE).toBe('finalColor')
    })
})
