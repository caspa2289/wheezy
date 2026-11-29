import {
    FINAL_RENDER_RESOURCE,
    type RenderFrameContext,
    type RenderResourceId,
    type RenderStage,
} from './RenderPipeline'

export interface FullscreenEffectOptions {
    id: string
    input: RenderResourceId
    output: RenderResourceId
    /** WGSL implementing effect_main(uv: vec2f, color: vec4f) -> vec4f */
    shader: string
    uniformSize?: number
    updateUniform?(data: ArrayBuffer, frame: RenderFrameContext): void
}

/** A cached, resizable fullscreen WGSL effect with named resource routing. */
export class FullscreenEffectStage implements RenderStage {
    readonly id: string
    readonly reads: readonly RenderResourceId[]
    readonly writes: readonly RenderResourceId[]
    enabled?: boolean

    #options: FullscreenEffectOptions
    #device?: GPUDevice
    #pipeline?: GPURenderPipeline
    #pipelineFormat?: GPUTextureFormat
    #inputView?: GPUTextureView
    #inputBindGroup?: GPUBindGroup
    #outputTexture?: GPUTexture
    #outputView?: GPUTextureView
    #outputWidth = 0
    #outputHeight = 0
    #outputFormat?: GPUTextureFormat
    #uniformData?: ArrayBuffer
    #uniformBuffer?: GPUBuffer

    constructor(options: FullscreenEffectOptions) {
        this.#options = options
        this.id = options.id
        this.reads = [options.input]
        this.writes = [options.output]
    }

    #ensure(frame: RenderFrameContext) {
        const device = frame.device
        const inputView = frame.getResourceView?.(this.#options.input)
        const width = frame.viewportWidth ?? 0
        const height = frame.viewportHeight ?? 0
        const format = frame.getResourceFormat?.(this.#options.input)
        if (!device || !inputView || !format || width <= 0 || height <= 0) {
            throw new Error(
                `effect "${this.id}" has an incomplete frame context`
            )
        }
        this.#device = device
        const finalOutput = this.#options.output === FINAL_RENDER_RESOURCE
        const outputFormat = finalOutput
            ? frame.getResourceFormat?.(FINAL_RENDER_RESOURCE)
            : format
        if (!outputFormat) {
            throw new Error(`effect "${this.id}" has no output format`)
        }

        if (!this.#pipeline || this.#pipelineFormat !== outputFormat) {
            const module = device.createShaderModule({
                label: `${this.id} shader`,
                code: `
                    @group(0) @binding(0)
                    var effect_input: texture_2d<f32>;

                    struct EffectVertexOutput {
                        @builtin(position) position: vec4f,
                        @location(0) uv: vec2f,
                    };

                    @vertex
                    fn vertex_main(@builtin(vertex_index) index: u32) -> EffectVertexOutput {
                        let positions = array<vec2f, 3>(
                            vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0)
                        );
                        let position = positions[index];
                        return EffectVertexOutput(
                            vec4f(position, 0.0, 1.0),
                            vec2f(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5)
                        );
                    }

                    ${this.#options.shader}

                    @fragment
                    fn fragment_main(in: EffectVertexOutput) -> @location(0) vec4f {
                        let color = textureLoad(
                            effect_input, vec2i(in.position.xy), 0
                        );
                        return effect_main(in.uv, color);
                    }
                `,
            })
            this.#pipeline = device.createRenderPipeline({
                label: `${this.id} pipeline`,
                layout: 'auto',
                vertex: { module, entryPoint: 'vertex_main', buffers: [] },
                fragment: {
                    module,
                    entryPoint: 'fragment_main',
                    targets: [{ format: outputFormat }],
                },
                primitive: { topology: 'triangle-list' },
            })
            this.#pipelineFormat = outputFormat
            this.#inputBindGroup = undefined
        }

        if (this.#options.uniformSize && !this.#uniformBuffer) {
            this.#uniformData = new ArrayBuffer(this.#options.uniformSize)
            this.#uniformBuffer = device.createBuffer({
                label: `${this.id} uniforms`,
                size: this.#options.uniformSize,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            })
            this.#inputBindGroup = undefined
        }

        if (
            !finalOutput &&
            (!this.#outputView ||
                this.#outputWidth !== width ||
                this.#outputHeight !== height ||
                this.#outputFormat !== outputFormat)
        ) {
            this.#outputTexture?.destroy()
            this.#outputTexture = device.createTexture({
                label: `${this.id} output`,
                size: [width, height],
                format: outputFormat,
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.TEXTURE_BINDING,
            })
            this.#outputView = this.#outputTexture.createView()
            this.#outputWidth = width
            this.#outputHeight = height
            this.#outputFormat = outputFormat
        }

        const outputView = finalOutput
            ? frame.getResourceView?.(FINAL_RENDER_RESOURCE)
            : this.#outputView
        if (!outputView) {
            throw new Error(`effect "${this.id}" has no output view`)
        }

        if (!this.#inputBindGroup || this.#inputView !== inputView) {
            this.#inputBindGroup = device.createBindGroup({
                label: `${this.id} input`,
                layout: this.#pipeline.getBindGroupLayout(0),
                entries: [
                    { binding: 0, resource: inputView },
                    ...(this.#uniformBuffer
                        ? [
                              {
                                  binding: 1,
                                  resource: { buffer: this.#uniformBuffer },
                              },
                          ]
                        : []),
                ],
            })
            this.#inputView = inputView
        }
        return outputView
    }

    encode(encoder: GPUCommandEncoder, frame: RenderFrameContext) {
        const outputView = this.#ensure(frame)
        if (
            this.#uniformData &&
            this.#uniformBuffer &&
            this.#options.updateUniform
        ) {
            this.#options.updateUniform(this.#uniformData, frame)
            this.#device!.queue.writeBuffer(
                this.#uniformBuffer,
                0,
                this.#uniformData
            )
        }
        const pass = encoder.beginRenderPass({
            label: this.id,
            colorAttachments: [
                {
                    view: outputView,
                    loadOp: 'clear',
                    clearValue: [0, 0, 0, 0],
                    storeOp: 'store',
                },
            ],
            timestampWrites: frame.timestampWrites,
        })
        pass.setPipeline(this.#pipeline!)
        pass.setBindGroup(0, this.#inputBindGroup!)
        pass.draw(3)
        pass.end()
        if (this.#options.output !== FINAL_RENDER_RESOURCE) {
            frame.setResourceView?.(this.#options.output, outputView)
        }
    }

    dispose() {
        this.#outputTexture?.destroy()
        this.#uniformBuffer?.destroy()
        this.#outputTexture = undefined
        this.#outputView = undefined
        this.#uniformBuffer = undefined
        this.#uniformData = undefined
        this.#pipeline = undefined
        this.#inputBindGroup = undefined
    }
}
