import { type BindGroupLayouts } from './BindGroupLayouts'
import { type RendererContext } from './RendererContext'
import {
    DEFAULT_SHADOW_DEPTH_FORMAT,
    HDR_TARGET_FORMAT,
    IBL_BRDF_LUT_SIZE,
    IBL_IRRADIANCE_SIZE,
    IBL_PREFILTER_MIP_LEVELS,
    IBL_PREFILTER_SIZE,
    SHADOW_ATLAS_SIZE,
} from './constants'

/**
 * All render targets and their views: the deferred G-buffer, the HDR/LDR post
 * targets, the shadow atlas and the IBL convolution targets. The shadow atlas
 * and IBL targets are fixed-size and created once; the viewport-sized targets
 * (G-buffer, HDR/LDR) and the bind groups referencing them are recreated by
 * `recreateViewportTargets()` when the renderer resizes.
 */
export class RenderTargets {
    readonly swapChainFormat: GPUTextureFormat
    readonly depthTextureFormat: GPUTextureFormat

    #device: GPUDevice
    #context: RendererContext
    #layouts: BindGroupLayouts

    // --- G-buffer (geometry pass MRT + depth) — viewport-sized ---
    #albedo!: GPUTextureView
    #normal!: GPUTextureView
    #depth!: GPUTextureView
    #metallicRoughness!: GPUTextureView
    #emission!: GPUTextureView
    /** linear HDR target of the lighting pass; the skybox composites into it too */
    #litColor!: GPUTextureView
    /** tonemapped LDR result the FXAA pass reads (luma in .a) */
    #postColor!: GPUTextureView
    /** the textures behind the views above — destroyed on recreation */
    #viewportTextures: GPUTexture[] = []

    // --- bind groups over the viewport targets (recreated with them) ---
    #gBufferBindGroup!: GPUBindGroup
    #postBindGroup!: GPUBindGroup
    #fxaaBindGroup!: GPUBindGroup

    // --- lazy fixed-size lighting resources ---
    #shadowAtlasTexture?: GPUTexture
    #shadowAtlasView?: GPUTextureView
    readonly shadowDepthSampler: GPUSampler
    #iblIrradianceTexture?: GPUTexture
    #iblPrefilteredTexture?: GPUTexture
    #iblBrdfLutTexture?: GPUTexture
    #iblIrradianceView?: GPUTextureView
    #iblPrefilteredView?: GPUTextureView
    #iblBrdfLutView?: GPUTextureView
    // trilinear, so roughness picks between the prefilter mip levels
    readonly iblSampler: GPUSampler

    readonly fxaaSampler: GPUSampler

    constructor(
        device: GPUDevice,
        context: RendererContext,
        layouts: BindGroupLayouts
    ) {
        this.swapChainFormat = context.swapChainFormat
        this.depthTextureFormat = context.depthTextureFormat
        this.#device = device
        this.#context = context
        this.#layouts = layouts

        this.shadowDepthSampler = device.createSampler({
            compare: 'less',
            magFilter: 'linear',
            minFilter: 'linear',
            label: 'shadow depth sampler',
        })

        this.iblSampler = device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
            mipmapFilter: 'linear',
        })

        this.fxaaSampler = device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
        })

        this.recreateViewportTargets()
    }

    ensureLightingResources() {
        if (!this.#shadowAtlasTexture) {
            this.#shadowAtlasTexture = this.#device.createTexture({
                label: 'shadowDepthTexture',
                size: [SHADOW_ATLAS_SIZE, SHADOW_ATLAS_SIZE, 1],
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.TEXTURE_BINDING,
                format: DEFAULT_SHADOW_DEPTH_FORMAT,
            })
            this.#shadowAtlasView = this.#shadowAtlasTexture.createView()
        }
        if (!this.#iblIrradianceTexture) {
            this.#iblIrradianceTexture = this.#device.createTexture({
                label: 'ibl irradiance',
                dimension: '2d',
                size: [IBL_IRRADIANCE_SIZE, IBL_IRRADIANCE_SIZE, 6],
                format: 'rgba8unorm',
                usage:
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.STORAGE_BINDING,
            })
            this.#iblIrradianceView = this.#iblIrradianceTexture.createView({
                dimension: 'cube',
            })
        }
        if (!this.#iblPrefilteredTexture) {
            this.#iblPrefilteredTexture = this.#device.createTexture({
                label: 'ibl prefiltered',
                dimension: '2d',
                size: [IBL_PREFILTER_SIZE, IBL_PREFILTER_SIZE, 6],
                format: 'rgba8unorm',
                mipLevelCount: IBL_PREFILTER_MIP_LEVELS,
                usage:
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.STORAGE_BINDING,
            })
            this.#iblPrefilteredView = this.#iblPrefilteredTexture.createView({
                dimension: 'cube',
            })
        }
        if (!this.#iblBrdfLutTexture) {
            this.#iblBrdfLutTexture = this.#device.createTexture({
                label: 'ibl brdf lut',
                size: [IBL_BRDF_LUT_SIZE, IBL_BRDF_LUT_SIZE],
                format: 'rgba16float',
                usage:
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.STORAGE_BINDING,
            })
            this.#iblBrdfLutView = this.#iblBrdfLutTexture.createView()
        }
    }

    get shadowAtlasTexture() {
        this.ensureLightingResources()
        return this.#shadowAtlasTexture!
    }
    get shadowAtlasView() {
        this.ensureLightingResources()
        return this.#shadowAtlasView!
    }
    get iblIrradianceTexture() {
        this.ensureLightingResources()
        return this.#iblIrradianceTexture!
    }
    get iblPrefilteredTexture() {
        this.ensureLightingResources()
        return this.#iblPrefilteredTexture!
    }
    get iblBrdfLutTexture() {
        this.ensureLightingResources()
        return this.#iblBrdfLutTexture!
    }
    get iblIrradianceView() {
        this.ensureLightingResources()
        return this.#iblIrradianceView!
    }
    get iblPrefilteredView() {
        this.ensureLightingResources()
        return this.#iblPrefilteredView!
    }
    get iblBrdfLutView() {
        this.ensureLightingResources()
        return this.#iblBrdfLutView!
    }

    get albedo() {
        return this.#albedo
    }
    get normal() {
        return this.#normal
    }
    get depth() {
        return this.#depth
    }
    get metallicRoughness() {
        return this.#metallicRoughness
    }
    get emission() {
        return this.#emission
    }
    get litColor() {
        return this.#litColor
    }
    get postColor() {
        return this.#postColor
    }
    get gBufferBindGroup() {
        return this.#gBufferBindGroup
    }
    get postBindGroup() {
        return this.#postBindGroup
    }
    get fxaaBindGroup() {
        return this.#fxaaBindGroup
    }

    /**
     * Recreates every viewport-sized target and the bind groups referencing
     * them at the context canvas's current size, destroying the previous
     * textures. Callers must rebuild anything that cached the old views
     * (FramePlan descriptors, the renderer's lighting bind group is NOT
     * affected — it only references fixed-size targets).
     */
    recreateViewportTargets() {
        const device = this.#device
        const context = this.#context
        const layouts = this.#layouts

        for (const texture of this.#viewportTextures) {
            texture.destroy()
        }
        this.#viewportTextures.length = 0

        const createTextureView = (format?: GPUTextureFormat) => {
            const texture = device.createTexture({
                size: [context.canvas.width, context.canvas.height],
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.TEXTURE_BINDING,
                format: format ?? context.swapChainFormat,
            })
            this.#viewportTextures.push(texture)
            return texture.createView()
        }

        this.#depth = createTextureView(context.depthTextureFormat)
        this.#normal = createTextureView('rgba16float')
        this.#albedo = createTextureView()
        this.#emission = createTextureView('rgba16float')
        this.#metallicRoughness = createTextureView()
        // HDR target of the lighting pass, consumed by the tonemapping post pass.
        // Not part of the geometry MRT set, so it does not count against
        // maxColorAttachmentBytesPerSample; rgba16float keeps intensities above 1.
        this.#litColor = createTextureView(HDR_TARGET_FORMAT)
        // tonemapped LDR result: the FXAA pass reads this (luma in .a) and writes
        // the swapchain. Skipped when anti-aliasing is off — the tonemap pass then
        // targets the swapchain directly.
        this.#postColor = createTextureView()

        this.#gBufferBindGroup = device.createBindGroup({
            label: 'gBuffer bindgroup',
            layout: layouts.gBuffer,
            entries: [
                { binding: 0, resource: this.#albedo },
                { binding: 1, resource: this.#normal },
                { binding: 2, resource: this.#metallicRoughness },
                { binding: 3, resource: this.#emission },
                { binding: 4, resource: this.#depth },
            ],
        })

        this.#postBindGroup = device.createBindGroup({
            label: 'post bind group',
            layout: layouts.post,
            entries: [{ binding: 0, resource: this.#litColor }],
        })

        this.#fxaaBindGroup = device.createBindGroup({
            label: 'fxaa bind group',
            layout: layouts.fxaa,
            entries: [
                { binding: 0, resource: this.#postColor },
                { binding: 1, resource: this.fxaaSampler },
            ],
        })
    }
}
