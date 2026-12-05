import type {
    IEngine,
    IGameObject,
    IScene,
    IScriptPropertyDefinition,
    RenderFrameContext,
    RenderStage,
} from '@wheezy/engine'

declare const WheezyEngine: IEngine

const ANIME_SHADER = `
    @group(0) @binding(0)
    var effect_input: texture_2d<f32>;

    struct VertexOutput {
        @builtin(position) position: vec4f,
        @location(0) uv: vec2f,
    };

    @vertex
    fn vertex_main(@builtin(vertex_index) index: u32) -> VertexOutput {
        let positions = array<vec2f, 3>(
            vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0)
        );
        let position = positions[index];
        return VertexOutput(
            vec4f(position, 0.0, 1.0),
            vec2f(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5)
        );
    }
    struct AnimeParams {
        style: f32,
        levels: f32,
        outline_strength: f32,
        outline_width: f32,
        edge_threshold: f32,
        saturation: f32,
        shadow_tint: f32,
        grain: f32,
        smoothing: f32,
        _pad0: f32,
        _pad1: f32,
        _pad2: f32,
    };

    @group(0) @binding(1)
    var<uniform> anime: AnimeParams;

    const LUMA: vec3f = vec3f(0.2126, 0.7152, 0.0722);

    fn anime_pixel(pixel: vec2i) -> vec3f {
        let dimensions = vec2i(textureDimensions(effect_input));
        return textureLoad(
            effect_input, clamp(pixel, vec2i(0), dimensions - vec2i(1)), 0
        ).rgb;
    }

    fn anime_luma(color: vec3f) -> f32 {
        return dot(color, LUMA);
    }

    struct AnimeNeighborhood {
        c: vec3f,
        tl: vec3f,
        t: vec3f,
        tr: vec3f,
        l: vec3f,
        r: vec3f,
        bl: vec3f,
        b: vec3f,
        br: vec3f,
    };

    fn anime_neighborhood(pixel: vec2i) -> AnimeNeighborhood {
        let radius = max(1, i32(round(anime.outline_width)));
        return AnimeNeighborhood(
            anime_pixel(pixel),
            anime_pixel(pixel + vec2i(-radius, -radius)),
            anime_pixel(pixel + vec2i(0, -radius)),
            anime_pixel(pixel + vec2i(radius, -radius)),
            anime_pixel(pixel + vec2i(-radius, 0)),
            anime_pixel(pixel + vec2i(radius, 0)),
            anime_pixel(pixel + vec2i(-radius, radius)),
            anime_pixel(pixel + vec2i(0, radius)),
            anime_pixel(pixel + vec2i(radius, radius))
        );
    }

    fn anime_blur(n: AnimeNeighborhood) -> vec3f {
        return (
            4.0 * n.c + 2.0 * (n.t + n.l + n.r + n.b)
            + n.tl + n.tr + n.bl + n.br
        ) / 16.0;
    }

    fn anime_edge(n: AnimeNeighborhood) -> f32 {
        let tl = anime_luma(n.tl);
        let t = anime_luma(n.t);
        let tr = anime_luma(n.tr);
        let l = anime_luma(n.l);
        let r = anime_luma(n.r);
        let bl = anime_luma(n.bl);
        let b = anime_luma(n.b);
        let br = anime_luma(n.br);
        let gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
        let gy = (bl + 2.0 * b + br) - (tl + 2.0 * t + tr);
        return sqrt(gx * gx + gy * gy);
    }

    fn anime_noise(pixel: vec2f) -> f32 {
        return fract(sin(dot(pixel, vec2f(12.9898, 78.233))) * 43758.5453);
    }

    fn effect_main(uv: vec2f) -> vec4f {
        let dimensions = vec2i(textureDimensions(effect_input));
        let pixel = vec2i(uv * vec2f(dimensions));
        let neighborhood = anime_neighborhood(pixel);
        let source = clamp(
            mix(neighborhood.c, anime_blur(neighborhood), anime.smoothing),
            vec3f(0.0), vec3f(1.0)
        );
        let luminance = anime_luma(source);
        let levels = max(2.0, anime.levels);
        let banded = clamp(
            floor(luminance * levels + 0.5) / (levels - 1.0), 0.0, 1.0
        );
        let color_bands = clamp(
            floor(source * levels + 0.5) / levels, vec3f(0.0), vec3f(1.0)
        );
        var stylized = source;
        var ink_color = vec3f(0.025, 0.035, 0.075);
        var threshold = anime.edge_threshold;

        if (anime.style < 0.5) {
            stylized = color_bands;
            let shadow = (1.0 - smoothstep(0.12, 0.58, luminance))
                * anime.shadow_tint;
            let highlight = smoothstep(0.55, 1.0, luminance)
                * anime.shadow_tint;
            stylized *= mix(vec3f(1.0), vec3f(0.58, 0.72, 1.0), shadow);
            stylized *= mix(vec3f(1.0), vec3f(1.08, 1.02, 0.9), highlight);
        } else if (anime.style < 1.5) {
            let cell = fract((vec2f(pixel) + vec2f(0.5)) / 6.0) - vec2f(0.5);
            let radius = mix(0.12, 0.48, 1.0 - banded);
            let dots = 1.0 - smoothstep(radius, radius + 0.08, length(cell));
            let screen_tone = mix(
                1.0, 0.55 + 0.45 * dots,
                1.0 - smoothstep(0.15, 0.75, luminance)
            );
            stylized = vec3f(banded * screen_tone);
            ink_color = vec3f(0.015);
            threshold *= 0.7;
        } else {
            stylized = mix(source, color_bands, 0.45);
            stylized *= vec3f(1.035, 1.0, 0.975);
            ink_color = vec3f(0.16, 0.09, 0.14);
            threshold *= 1.25;
        }

        if (anime.style < 0.5 || anime.style > 1.5) {
            let graded_luma = anime_luma(stylized);
            stylized = mix(vec3f(graded_luma), stylized, anime.saturation);
        }
        stylized += vec3f((anime_noise(vec2f(pixel)) - 0.5) * anime.grain);
        let ink = smoothstep(
            threshold, threshold * 2.0 + 0.0001, anime_edge(neighborhood)
        ) * anime.outline_strength;
        let result = clamp(mix(stylized, ink_color, ink), vec3f(0.0), vec3f(1.0));
        return vec4f(result, anime_luma(result));
    }

    @fragment
    fn fragment_main(in: VertexOutput) -> @location(0) vec4f {
        return effect_main(in.uv);
    }
`

class AnimeEffectStage implements RenderStage {
    readonly id = 'anime-look'
    readonly reads = ['scene.ldr']
    readonly writes = ['scene.ldr']

    #parameters: () => number[]
    #device?: GPUDevice
    #pipeline?: GPURenderPipeline
    #inputView?: GPUTextureView
    #bindGroup?: GPUBindGroup
    #outputTexture?: GPUTexture
    #outputView?: GPUTextureView
    #outputWidth = 0
    #outputHeight = 0
    #uniformBuffer?: GPUBuffer
    #uniformData = new ArrayBuffer(48)
    #uniformView = new DataView(this.#uniformData)

    constructor(parameters: () => number[]) {
        this.#parameters = parameters
    }

    encode(encoder: GPUCommandEncoder, frame: RenderFrameContext) {
        const device = frame.device
        const input = frame.getResourceView?.('scene.ldr')
        const width = frame.viewportWidth ?? 0
        const height = frame.viewportHeight ?? 0
        const format = frame.getResourceFormat?.('scene.ldr')
        if (!device || !input || !format || width <= 0 || height <= 0) {
            throw new Error('AnimeLook has an incomplete frame context')
        }
        this.#device = device
        if (!this.#pipeline) {
            const module = device.createShaderModule({
                label: 'Anime look shader',
                code: ANIME_SHADER,
            })
            this.#pipeline = device.createRenderPipeline({
                label: 'Anime look pipeline',
                layout: 'auto',
                vertex: { module, entryPoint: 'vertex_main' },
                fragment: {
                    module,
                    entryPoint: 'fragment_main',
                    targets: [{ format }],
                },
                primitive: { topology: 'triangle-list' },
            })
            this.#bindGroup = undefined
        }
        if (!this.#uniformBuffer) {
            this.#uniformBuffer = device.createBuffer({
                label: 'Anime look uniforms',
                size: this.#uniformData.byteLength,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            })
            this.#bindGroup = undefined
        }
        if (
            !this.#outputView ||
            this.#outputWidth !== width ||
            this.#outputHeight !== height
        ) {
            this.#outputTexture?.destroy()
            this.#outputTexture = device.createTexture({
                label: 'Anime look output',
                size: [width, height],
                format,
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.TEXTURE_BINDING,
            })
            this.#outputView = this.#outputTexture.createView()
            this.#outputWidth = width
            this.#outputHeight = height
        }
        if (!this.#bindGroup || this.#inputView !== input) {
            this.#bindGroup = device.createBindGroup({
                label: 'Anime look input',
                layout: this.#pipeline.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: input },
                    {
                        binding: 1,
                        resource: { buffer: this.#uniformBuffer },
                    },
                ],
            })
            this.#inputView = input
        }
        this.#parameters().forEach((value, index) =>
            this.#uniformView.setFloat32(index * 4, value, true)
        )
        device.queue.writeBuffer(this.#uniformBuffer, 0, this.#uniformData)
        const pass = encoder.beginRenderPass({
            label: this.id,
            colorAttachments: [
                {
                    view: this.#outputView,
                    loadOp: 'clear',
                    clearValue: [0, 0, 0, 1],
                    storeOp: 'store',
                },
            ],
            timestampWrites: frame.timestampWrites,
        })
        pass.setPipeline(this.#pipeline)
        pass.setBindGroup(0, this.#bindGroup)
        pass.draw(3)
        pass.end()
        frame.setResourceView?.('scene.ldr', this.#outputView)
    }

    dispose() {
        this.#outputTexture?.destroy()
        this.#uniformBuffer?.destroy()
        this.#outputTexture = undefined
        this.#outputView = undefined
        this.#uniformBuffer = undefined
        this.#pipeline = undefined
        this.#bindGroup = undefined
    }
}

export default class AnimeLook {
    static properties = {
        variant: {
            kind: 'select',
            default: 'cel',
            options: ['cel', 'manga', 'soft'],
        },
        levels: { kind: 'number', default: 5, min: 2, max: 12, step: 1 },
        outlineStrength: {
            kind: 'number',
            default: 0.8,
            min: 0,
            max: 1,
            step: 0.05,
        },
        outlineWidth: {
            kind: 'number',
            default: 1,
            min: 1,
            max: 3,
            step: 1,
        },
        edgeThreshold: {
            kind: 'number',
            default: 0.16,
            min: 0.01,
            max: 0.5,
            step: 0.01,
        },
        saturation: {
            kind: 'number',
            default: 1.2,
            min: 0,
            max: 2,
            step: 0.05,
        },
        shadowTint: {
            kind: 'number',
            default: 0.25,
            min: 0,
            max: 1,
            step: 0.05,
        },
        grain: {
            kind: 'number',
            default: 0,
            min: 0,
            max: 0.1,
            step: 0.005,
        },
        smoothing: {
            kind: 'number',
            default: 0.65,
            min: 0,
            max: 1,
            step: 0.05,
        },
    } satisfies Record<string, IScriptPropertyDefinition>

    gameObject!: IGameObject
    scene!: IScene
    variant!: string
    levels!: number
    outlineStrength!: number
    outlineWidth!: number
    edgeThreshold!: number
    saturation!: number
    shadowTint!: number
    grain!: number
    smoothing!: number

    #effect?: AnimeEffectStage

    onSceneActivate() {
        const renderer = WheezyEngine.renderer
        if (this.#effect && renderer.pipeline.has(this.#effect.id)) return
        this.#remove()
        if (
            !renderer.pipeline.has('tonemap') ||
            !renderer.pipeline.has('fxaa')
        ) {
            throw new Error('AnimeLook requires the deferred render pipeline')
        }
        renderer.antiAliasing = 'fxaa'
        this.#effect = new AnimeEffectStage(() => [
            this.variant === 'manga' ? 1 : this.variant === 'soft' ? 2 : 0,
            this.levels,
            this.outlineStrength,
            this.outlineWidth,
            this.edgeThreshold,
            this.saturation,
            this.shadowTint,
            this.grain,
            this.smoothing,
            0,
            0,
            0,
        ])
        renderer.pipeline.add(this.#effect, { before: 'fxaa' })
    }

    onSceneDeactivate() {
        this.#remove()
    }

    onDestroy() {
        this.#remove()
    }

    #remove() {
        if (!this.#effect) return
        const renderer = WheezyEngine.renderer
        if (renderer.pipeline.has(this.#effect.id)) {
            renderer.pipeline.remove(this.#effect.id)
        } else {
            this.#effect.dispose()
        }
        this.#effect = undefined
    }
}
