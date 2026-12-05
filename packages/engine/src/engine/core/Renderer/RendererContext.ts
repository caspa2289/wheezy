import { Profiler } from '../Profiler'
import { DEFAULT_DEPTH_FORMAT, DEFAULT_SWAP_CHAIN_FORMAT } from './constants'

/**
 * GPU adapter/device and the canvas context: everything about *where*
 * rendering happens.
 *
 * The canvas is sized once here at init (to `document.body` × devicePixelRatio)
 * and is owned by `Renderer.resize(width, height)` afterwards — that rewrites
 * `canvas.width/height` and recreates every viewport-sized target and bind
 * group, the light cluster grid and the frame plan to match, so the G-buffer is
 * never stale against the canvas.
 *
 * Normal render resolution IS the canvas backing-store size. One-off captures
 * instead use `Renderer.captureImage`, which temporarily resizes those targets,
 * renders into a dedicated COPY_SRC texture and restores the canvas afterwards.
 * Each side is capped by the adapter's `maxTextureDimension2D` (8192 by default
 * — no higher limit is requested below, only the optional `timestamp-query`
 * feature). At 8K the seven viewport-sized targets total ~40 bytes/pixel,
 * i.e. ~1.3 GB before the capture texture and readback buffer.
 *
 * The swapchain is configured with `RENDER_ATTACHMENT` only; offscreen captures
 * do not read or present through it.
 */
export class RendererContext {
    adapter!: GPUAdapter
    device!: GPUDevice
    context!: GPUCanvasContext
    /** timestamp queries are wired only when the profiler runs and the adapter supports them */
    gpuTimingSupported = false

    readonly #canvas: HTMLCanvasElement

    constructor(canvas: HTMLCanvasElement) {
        this.#canvas = canvas
    }

    get canvas() {
        return this.#canvas
    }

    get swapChainFormat() {
        return DEFAULT_SWAP_CHAIN_FORMAT
    }

    get depthTextureFormat() {
        return DEFAULT_DEPTH_FORMAT
    }

    async init() {
        const adapter = await navigator.gpu.requestAdapter()

        if (!adapter) {
            throw new Error('GPU Adapter Unavailable')
        }

        this.gpuTimingSupported =
            Profiler.enabled && adapter.features.has('timestamp-query')

        const device = await adapter.requestDevice({
            requiredFeatures: this.gpuTimingSupported
                ? ['timestamp-query']
                : [],
        })

        this.adapter = adapter
        this.device = device

        const canvas = this.#canvas
        canvas.width = document.body.clientWidth * window.devicePixelRatio
        canvas.height = document.body.clientHeight * window.devicePixelRatio

        const context = canvas.getContext('webgpu') as GPUCanvasContext | null

        if (!context) {
            throw new Error('Failed to acquire GpuCanvasContext')
        }

        context.configure({
            device,
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
            format: DEFAULT_SWAP_CHAIN_FORMAT,
        })

        this.context = context
    }

    getCurrentTextureView() {
        return this.context.getCurrentTexture().createView()
    }
}
