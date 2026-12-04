import {
    FINAL_RENDER_RESOURCE,
    RenderPipeline,
    type RenderFrameContext,
    type RenderResourceId,
    type RenderStage,
} from './RenderPipeline'

export type RenderPassHandler = (encoder: GPUCommandEncoder) => void
export type DeferredPassHandlers = Partial<Record<string, RenderPassHandler>>

const GBUFFER_READS = [
    'gbuffer.albedo',
    'gbuffer.normal',
    'gbuffer.metallicRoughness',
    'gbuffer.emission',
    'depth',
]

export function createDeferredPipeline(
    handlers: DeferredPassHandlers = {},
    antiAliasing: 'none' | 'fxaa' = 'fxaa'
): RenderPipeline {
    const makeStage = (
        id: string,
        reads: readonly RenderResourceId[],
        writes: readonly RenderResourceId[],
        shouldRun?: (frame: RenderFrameContext) => boolean
    ): RenderStage => ({
        id,
        reads,
        writes,
        shouldRun,
        encode:
            handlers[id] ??
            ((encoder, frame) => frame.encodePass?.(id, encoder)),
    })
    const fxaa = makeStage('fxaa', ['scene.ldr'], [FINAL_RENDER_RESOURCE])
    fxaa.enabled = antiAliasing === 'fxaa'
    const tonemap: RenderStage = {
        id: 'tonemap',
        reads: ['scene.hdr'],
        get writes() {
            return pipeline.has('fxaa') && fxaa.enabled !== false
                ? ['scene.ldr']
                : [FINAL_RENDER_RESOURCE]
        },
        encode:
            handlers['tonemap'] ??
            ((encoder, frame) => frame.encodePass?.('tonemap', encoder)),
    }
    const pipeline = new RenderPipeline([
        makeStage('geometry', [], GBUFFER_READS),
        // deferred decals rewrite the G-buffer the geometry pass produced, so
        // lighting/shadows/IBL pick them up automatically. Filtered out for
        // scenes without decals — the stage then costs nothing at all.
        makeStage(
            'decal',
            GBUFFER_READS,
            GBUFFER_READS,
            (frame) => frame.decals === true
        ),
        makeStage(
            'shadow',
            [],
            ['shadowAtlas'],
            (frame) => frame.shadow === true
        ),
        makeStage(
            'culling',
            [],
            ['lightClusters'],
            (frame) => frame.culling === true
        ),
        makeStage(
            'lighting',
            [...GBUFFER_READS, 'shadowAtlas', 'lightClusters'],
            ['scene.hdr']
        ),
        makeStage('skybox', ['scene.hdr', 'depth'], ['scene.hdr']),
        tonemap,
        fxaa,
    ])
    return pipeline
}

export function createAlbedoPipeline(
    handlers: DeferredPassHandlers = {},
    antiAliasing: 'none' | 'fxaa' = 'none'
): RenderPipeline {
    const encode = (id: string): RenderStage['encode'] =>
        handlers[id] ?? ((encoder, frame) => frame.encodePass?.(id, encoder))
    const fxaa: RenderStage = {
        id: 'fxaa',
        reads: ['scene.ldr'],
        writes: [FINAL_RENDER_RESOURCE],
        enabled: antiAliasing === 'fxaa',
        encode: encode('fxaa'),
    }
    const present: RenderStage = {
        id: 'present',
        reads: ['gbuffer.albedo'],
        get writes() {
            return pipeline.has('fxaa') && fxaa.enabled !== false
                ? ['scene.ldr']
                : [FINAL_RENDER_RESOURCE]
        },
        encode: encode('present'),
    }
    const pipeline = new RenderPipeline(
        [
            {
                id: 'geometry',
                writes: ['gbuffer.albedo', 'depth'],
                encode: encode('geometry'),
            },
            present,
            fxaa,
        ],
        { geometryVariant: 'unlit' }
    )
    return pipeline
}
