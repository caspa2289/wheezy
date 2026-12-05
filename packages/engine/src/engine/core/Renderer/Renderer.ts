import { type Mat4, mat4, vec3 } from 'wgpu-matrix'
import {
    type GeometryPipelineVariant,
    type IMesh,
    type IImageCaptureOptions,
    type IRenderer,
    type IRendererProps,
    type IScene,
    type ISceneEnvironment,
    type ISkin,
    RENDER_OUTPUT_SOURCES,
    type TAntiAliasing,
    type TRenderOutputSource,
    type TSkyboxBitmaps,
} from '../../types'
import { Profiler } from '../Profiler'
import { BindGroupLayouts } from './BindGroupLayouts'
import { Environment } from './Environment'
import { FramePlan } from './FramePlan'
import { type RenderFrameContext, type RenderPipeline } from './RenderPipeline'
import { GpuTimer } from './GpuTimer'
import { DecalUploader } from './DecalUploader'
import { LightUploader } from './LightUploader'
import { alignTo, MeshGpuData } from './MeshGpuData'
import { Pipelines } from './Pipelines'
import { RenderTargets } from './RenderTargets'
import { RendererContext } from './RendererContext'
import { SceneTraversal } from './SceneTraversal'
import { ShadowCasters } from './ShadowCasters'
import { SkinningUploader } from './SkinningUploader'
import { StagingBuffers } from './StagingBuffers'
import {
    ANIM_DRAW_SLOT_SIZE,
    DECAL_BOX_VERTICES,
    DECAL_INDEX_SLOT_SIZE,
    HDR_TARGET_FORMAT,
    NODE_INDEX_SLOT_SIZE,
    SHADOW_INDEX_SLOT_SIZE,
    VIEW_PARAMS_EXPOSURE_SLOT,
} from './constants'

// per-frame scratch for the view-projection product and its inverse (both
// accept a dst argument — no per-frame allocation)
const scratchViewProjection = mat4.create()
const scratchInverseViewProjection = mat4.create()
// per-frame scratch for the camera's resolved world pose
const scratchCameraWorld = mat4.create()
const scratchCameraView = mat4.create()
const scratchCameraPosition = vec3.create()
const scratchShadowViewProjection = mat4.create()

/**
 * Renderer orchestration: owns the subsystem instances, wires the two
 * cross-system bind groups, and drives the frame — upload (view params,
 * shadow atlas, lights, culling, skybox), traverse, then iterate the frame
 * plan's resolved pass list. All GPU resources are persistent; a frame
 * creates nothing but the command encoder and the swapchain view.
 */
export class Renderer implements IRenderer {
    #context: RendererContext
    #initialPipeline?: RenderPipeline
    #staging!: StagingBuffers
    #layouts!: BindGroupLayouts
    #targets!: RenderTargets
    #gpuTimer!: GpuTimer
    #pipelines!: Pipelines
    #environment!: Environment
    #lightUploader!: LightUploader
    #decalUploader!: DecalUploader
    #shadowCasters!: ShadowCasters
    #skinning!: SkinningUploader
    #meshGpuData!: MeshGpuData
    #traversal!: SceneTraversal
    #framePlan!: FramePlan

    // group 3 of the lighting pipeline: shadow atlas + comparison sampler +
    // shadow data + cluster culling results + IBL, merged into one static bind
    // group (maxBindGroups defaults to 4 and all four are in use)
    #lightingShadowBindGroup!: GPUBindGroup

    #passHandlers!: Record<string, (encoder: GPUCommandEncoder) => void>
    #frameScene!: IScene
    // reusable dynamic bind-group offsets (one dynamic binding per call)
    #dynamicOffsets = new Uint32Array(1)
    #frameResources = new Map<string, GPUTextureView>()
    #postInputCache = new Map<GPUTextureView, GPUBindGroup>()
    #fxaaInputCache = new Map<GPUTextureView, GPUBindGroup>()
    #renderFrameContext: RenderFrameContext = {
        encodePass: (id, encoder) => this.#passHandlers[id]?.(encoder),
        getResourceView: (id) => this.#frameResources.get(id),
        setResourceView: (id, view) => this.#frameResources.set(id, view),
        getResourceFormat: (id) =>
            id === 'scene.hdr' ? HDR_TARGET_FORMAT : this.swapChainFormat,
    }

    // environment tint and strength for the image-based lighting term — white
    // at full strength means "the skybox lights the scene as authored"
    public ambientLightColor = vec3.create(1, 1, 1)
    public ambientLightIntensity: number = 1
    // applied to the HDR lighting result before tonemapping (1 = unchanged)
    public exposure: number = 1

    #antiAliasing: TAntiAliasing = 'fxaa'
    #outputSource: TRenderOutputSource = RENDER_OUTPUT_SOURCES.DEFAULT
    #geometryVariant: GeometryPipelineVariant = 'deferred'
    #environmentReady = false
    #pendingSkybox?: TSkyboxBitmaps | null

    constructor({ canvas, pipeline }: IRendererProps) {
        this.#context = new RendererContext(canvas)
        this.#initialPipeline = pipeline
    }

    public async init() {
        await this.#context.init()
        const device = this.#context.device

        this.#staging = new StagingBuffers()
        this.#layouts = new BindGroupLayouts(device)
        this.#targets = new RenderTargets(device, this.#context, this.#layouts)
        this.#gpuTimer = new GpuTimer(device, this.#context.gpuTimingSupported)
        this.#pipelines = new Pipelines(device, this.#layouts, this.#targets)
        this.#environment = new Environment(
            device,
            this.#pipelines,
            this.#targets,
            this.#layouts,
            this.#staging
        )
        this.#lightUploader = new LightUploader(
            device,
            this.#layouts,
            this.#staging,
            this.#context.canvas
        )
        this.#decalUploader = new DecalUploader(
            device,
            this.#layouts,
            this.#staging
        )
        // the decal pass samples the G-buffer depth, which is viewport-sized
        this.#decalUploader.rebindDepth(this.#targets.depth)
        this.#shadowCasters = new ShadowCasters(
            device,
            this.#layouts,
            this.#staging
        )
        this.#skinning = new SkinningUploader(
            device,
            this.#layouts,
            this.#staging
        )
        this.#meshGpuData = new MeshGpuData(
            device,
            this.#layouts,
            this.#pipelines,
            this.#skinning
        )
        this.#traversal = new SceneTraversal(
            device,
            this.#layouts,
            this.#staging,
            this.#skinning
        )
        this.#passHandlers = {
            geometry: this.#encodeGeometryPass,
            decal: this.#encodeDecalPass,
            shadow: this.#encodeShadowPass,
            culling: this.#encodeCullingPass,
            lighting: this.#encodeLightingPass,
            skybox: this.#encodeSkyboxPass,
            tonemap: this.#encodePostPass,
            present: this.#encodePresentPass,
            fxaa: this.#encodeFxaaPass,
        }
        this.#framePlan = new FramePlan(
            device,
            this.#targets,
            this.#layouts,
            this.#staging,
            this.#gpuTimer,
            this.#antiAliasing,
            this.#passHandlers,
            this.#initialPipeline
        )
        this.#geometryVariant = this.#framePlan.pipeline.geometryVariant

        // the init ordering constraints are constructor dependencies now:
        // the IBL views exist before this group is built, and so do the
        // cluster buffers and the shadow-data buffer
        if (this.#framePlan.pipeline.has('lighting')) {
            this.#lightingShadowBindGroup =
                this.#createLightingShadowBindGroup()
        }

        this.#framePlan.setOutputSource(this.#outputSource)

        if (
            this.#framePlan.pipeline.has('lighting') ||
            this.#framePlan.pipeline.has('skybox')
        ) {
            await this.setDefaultSkyBoxTexture()
        }
    }

    public dispose() {
        this.#framePlan.pipeline.dispose()
        this.#context.device.destroy()
    }

    public async setDefaultSkyBoxTexture() {
        await this.#environment.setDefaultSkyBoxTexture()
        this.#environmentReady = true
    }

    public applySceneEnvironment(environment?: ISceneEnvironment) {
        this.ambientLightColor = environment?.ambientColor
            ? vec3.clone(environment.ambientColor)
            : vec3.create(1, 1, 1)
        this.ambientLightIntensity = environment?.ambientIntensity ?? 1
        this.exposure = environment?.exposure ?? 1
        this.antiAliasing = environment?.antiAliasing ?? 'fxaa'
        if (
            !this.#framePlan.pipeline.has('lighting') &&
            !this.#framePlan.pipeline.has('skybox')
        ) {
            this.#pendingSkybox = environment?.skyboxBitmaps ?? null
            return
        }
        this.#pendingSkybox = undefined
        if (environment?.skyboxBitmaps) {
            this.setSkyBoxTexture(environment.skyboxBitmaps)
        } else {
            void this.setDefaultSkyBoxTexture()
        }
    }

    public setSkyBoxTexture(bitmaps: TSkyboxBitmaps) {
        this.#environment.setSkyBoxTexture(bitmaps)
        this.#environmentReady = true
    }

    public buildRenderPipeline(mesh: IMesh, scene: IScene) {
        this.#meshGpuData.buildRenderPipeline(mesh, scene)
    }

    /**
     * Releases one mesh's renderer-side GPU data (per-mesh buffers, anim-draw
     * slot, morph block) and resets `isPipelineBuilt` so it can be rebuilt
     * later. Called by `Scene.destroyGameObject`.
     */
    public releaseMesh(mesh: IMesh, scene: IScene) {
        this.#meshGpuData.releaseMesh(scene, mesh)
    }

    /**
     * Re-uploads one mesh's material parameter buffer after its material
     * factors were mutated in place (editor material edits) — the values are
     * baked into the uniform buffer at pipeline-build time.
     */
    public updateMaterialParams(mesh: IMesh, scene: IScene) {
        this.#meshGpuData.updateMaterialParams(scene, mesh)
    }

    /**
     * Releases every remaining per-scene GPU resource the renderer tracks
     * (mesh data entries and the scene's skinning palette runs) — the GPU
     * half of `Scene.dispose`.
     */
    public releaseScene(scene: IScene) {
        this.#meshGpuData.releaseScene(scene)
    }

    /**
     * Releases one skin's joint-palette run and GPU views (single-model
     * removal — `Scene.destroyGameObject` calls this for skins whose
     * skeleton was destroyed).
     */
    public releaseSkin(skin: ISkin) {
        this.#skinning.releaseSkin(skin)
    }

    /**
     * Resizes the rendering viewport (device pixels): backs the canvas at the
     * new size, recreates every viewport-sized target and bind group, resizes
     * the light-culling cluster grid, rebinds the decal depth view, rebuilds
     * the frame plan and the lighting bind group, and rebuilds the last
     * rendered scene's active camera projection. Cameras of not-yet-rendered
     * scenes must be constructed (or `resize`d) with the new canvas size by
     * their creator.
     *
     * This is the ONLY resolution control — there is no scale factor or
     * supersampling path, so rendering above the display size means passing a
     * larger size here (each side capped by `maxTextureDimension2D`, 8192 by
     * default). Beware `Engine.observeCanvas`/`initEngine({ autoResize })`,
     * which re-imposes CSS size × devicePixelRatio on the next layout change,
     * and the VRAM cost: the viewport-sized targets total ~40 bytes/pixel.
     */
    public resize(width: number, height: number) {
        const canvas = this.#context.canvas
        if (width <= 0 || height <= 0) {
            return
        }
        if (canvas.width === width && canvas.height === height) {
            return
        }
        canvas.width = width
        canvas.height = height

        this.#targets.recreateViewportTargets()
        this.#postInputCache.clear()
        this.#fxaaInputCache.clear()
        this.#lightUploader.resize(width, height)
        this.#decalUploader?.rebindDepth(this.#targets.depth)
        if (this.#framePlan.pipeline.has('lighting')) {
            this.#lightingShadowBindGroup =
                this.#createLightingShadowBindGroup()
        }
        this.#framePlan.rebuild(this.#antiAliasing)
        this.#frameScene?.camera.resize(width, height)
    }

    #createLightingShadowBindGroup(): GPUBindGroup {
        // group 3 of the lighting pipeline: shadow atlas + comparison sampler +
        // shadow data + cluster culling results + IBL, merged into one static
        // bind group (maxBindGroups defaults to 4 and all four are in use).
        // Rebuilt on resize — the cluster buffers are recreated there.
        return this.#context.device.createBindGroup({
            label: 'shadow bind group',
            layout: this.#layouts.shadow,
            entries: [
                { binding: 0, resource: this.#targets.shadowAtlasView },
                { binding: 1, resource: this.#targets.shadowDepthSampler },
                {
                    binding: 2,
                    resource: { buffer: this.#shadowCasters.dataBuffer },
                },
                {
                    binding: 3,
                    resource: {
                        buffer: this.#lightUploader.clusterCountsBuffer,
                    },
                },
                {
                    binding: 4,
                    resource: {
                        buffer: this.#lightUploader.clusterIndicesBuffer,
                    },
                },
                { binding: 5, resource: this.#targets.iblIrradianceView },
                { binding: 6, resource: this.#targets.iblPrefilteredView },
                { binding: 7, resource: this.#targets.iblBrdfLutView },
                { binding: 8, resource: this.#targets.iblSampler },
            ],
        })
    }

    get device() {
        return this.#context.device
    }

    get adapter() {
        return this.#context.adapter
    }

    get context() {
        return this.#context.context
    }

    get swapChainFormat() {
        return this.#context.swapChainFormat
    }

    get depthTextureFormat() {
        return this.#context.depthTextureFormat
    }

    get lightsBindGroupLayout() {
        return this.#layouts.lights
    }

    get antiAliasing() {
        return this.#antiAliasing
    }

    set antiAliasing(value: TAntiAliasing) {
        this.#antiAliasing = value
        if (this.#framePlan?.pipeline.has('fxaa')) {
            this.#framePlan.pipeline.setEnabled('fxaa', value === 'fxaa')
        }
        this.#framePlan?.rebuild(value)
    }

    get pipeline(): RenderPipeline {
        return this.#framePlan.pipeline
    }

    get decalDrawCount(): number {
        return this.#decalUploader?.frameCount ?? 0
    }

    setPipeline(
        pipeline: RenderPipeline,
        options: { disposePrevious?: boolean } = {}
    ) {
        this.#framePlan.setPipeline(pipeline, options)
        this.setGeometryVariant(pipeline.geometryVariant)
        if (pipeline.has('lighting')) {
            this.#lightingShadowBindGroup =
                this.#createLightingShadowBindGroup()
        }
        if (pipeline.has('lighting') || pipeline.has('skybox')) {
            if (this.#pendingSkybox !== undefined) {
                const pending = this.#pendingSkybox
                this.#pendingSkybox = undefined
                if (pending) {
                    this.setSkyBoxTexture(pending)
                } else {
                    void this.setDefaultSkyBoxTexture()
                }
            } else if (!this.#environmentReady) {
                void this.setDefaultSkyBoxTexture()
            }
        }
    }

    setGeometryVariant(variant: GeometryPipelineVariant) {
        this.#geometryVariant = variant
        if (this.#frameScene) {
            this.#meshGpuData.setGeometryVariant(this.#frameScene, variant)
        }
    }

    get outputSource() {
        return this.#outputSource
    }

    set outputSource(value: TRenderOutputSource) {
        if (this.#outputSource === value) {
            return
        }
        this.#outputSource = value
        this.#framePlan?.setOutputSource(value)
    }

    #resourceView(id: string): GPUTextureView {
        const view = this.#frameResources.get(id)
        if (!view) {
            throw new Error(`render resource "${id}" is unavailable`)
        }
        return view
    }

    #postInput(view: GPUTextureView): GPUBindGroup {
        let group = this.#postInputCache.get(view)
        if (!group) {
            group = this.device.createBindGroup({
                label: 'dynamic post input',
                layout: this.#layouts.post,
                entries: [{ binding: 0, resource: view }],
            })
            this.#postInputCache.set(view, group)
        }
        return group
    }

    #fxaaInput(view: GPUTextureView): GPUBindGroup {
        let group = this.#fxaaInputCache.get(view)
        if (!group) {
            group = this.device.createBindGroup({
                label: 'dynamic fxaa input',
                layout: this.#layouts.fxaa,
                entries: [
                    { binding: 0, resource: view },
                    { binding: 1, resource: this.#targets.fxaaSampler },
                ],
            })
            this.#fxaaInputCache.set(view, group)
        }
        return group
    }

    #resetFrameResources(swapchain: GPUTextureView) {
        this.#frameResources.set('gbuffer.albedo', this.#targets.albedo)
        this.#frameResources.set('gbuffer.normal', this.#targets.normal)
        this.#frameResources.set(
            'gbuffer.metallicRoughness',
            this.#targets.metallicRoughness
        )
        this.#frameResources.set('gbuffer.emission', this.#targets.emission)
        this.#frameResources.set('depth', this.#targets.depth)
        this.#frameResources.set('scene.hdr', this.#targets.litColor)
        this.#frameResources.set('scene.ldr', this.#targets.postColor)
        this.#frameResources.set('finalColor', swapchain)
        this.#renderFrameContext.device = this.device
        this.#renderFrameContext.viewportWidth = this.#context.canvas.width
        this.#renderFrameContext.viewportHeight = this.#context.canvas.height
    }

    public render(scene: IScene, outputView?: GPUTextureView) {
        const frameStart = performance.now()

        // resolve every light's world pose from its parent's scene-tree world
        // matrix — before the gizmos and all light consumers read them
        this.#lightUploader.resolvePoses(scene)

        // per-frame gizmo hooks (light/collider markers, editor overlays),
        // run after the light poses resolve and before the traversal so
        // attach/detach/re-pose takes effect this frame — the Scene base
        // registers the engine's default syncers, scenes add their own
        const gizmoSyncers = scene.gizmoSyncers
        for (let i = 0; i < gizmoSyncers.length; i++) {
            gizmoSyncers[i]!(scene)
        }

        this.#frameScene = scene
        this.#meshGpuData.setGeometryVariant(scene, this.#geometryVariant)

        const staging = this.#staging
        const floats = staging.viewParamsFloats
        const ints = staging.viewParamsInts

        // resolve the camera's world pose (scene-tree ancestors × its local
        // matrix) and write the derived view back onto the camera, so every
        // consumer this frame reads the view that actually gets rendered
        const cameraWorld = this.#cameraWorldMatrix(scene, scratchCameraWorld)
        scene.camera.view = mat4.inverse(cameraWorld, scratchCameraView)
        scratchCameraPosition[0] = cameraWorld[12]!
        scratchCameraPosition[1] = cameraWorld[13]!
        scratchCameraPosition[2] = cameraWorld[14]!

        // inverse view-projection for world-position reconstruction in the
        // deferred lighting pass (float offset 40 — see ViewParams in lighting.wgsl)
        const inverseViewProjection = mat4.inverse(
            mat4.mul(
                scene.camera.projectionMatrix,
                scene.camera.view,
                scratchViewProjection
            ),
            scratchInverseViewProjection
        )

        floats.set(scene.camera.projectionMatrix, 0)
        floats.set(scene.camera.view, 16)
        floats[32] = cameraWorld[12]!
        floats[33] = cameraWorld[13]!
        floats[34] = cameraWorld[14]!
        floats[35] = cameraWorld[15]!
        // environment tint (rgb) and strength (a) for the IBL term
        floats[36] = this.ambientLightColor[0]!
        floats[37] = this.ambientLightColor[1]!
        floats[38] = this.ambientLightColor[2]!
        floats[39] = this.ambientLightIntensity
        floats.set(inverseViewProjection, 40)
        // camera range + cluster grid for the light-culling compute pass
        // (floats 56/57 as f32, 58–61 as u32 — see ViewParams in lightCulling.wgsl)
        floats[56] = scene.camera.zNear
        floats[57] = scene.camera.zFar
        ints[58] = this.#lightUploader.clusterTilesX
        ints[59] = this.#lightUploader.clusterTilesY
        ints[60] = this.#context.canvas.width
        ints[61] = this.#context.canvas.height
        // post-pass exposure (see ViewParams in post.wgsl)
        floats[VIEW_PARAMS_EXPOSURE_SLOT] = this.exposure

        const lighting = this.#framePlan.pipeline.isEnabled('lighting')
        if (lighting) {
            this.#lightUploader.computeRanges(scene)
            const casterBases = this.#shadowCasters.allocate(
                scene,
                scratchCameraPosition,
                inverseViewProjection,
                this.#lightUploader.pointRanges,
                this.#lightUploader.spotRanges
            )
            this.#lightUploader.upload(scene, casterBases)
            if (scene.pointLights.length > 0 || scene.spotLights.length > 0) {
                this.#lightUploader.updateCullLights(scene)
            }
        }
        this.#framePlan.flushViewParams()
        if (this.#framePlan.pipeline.isEnabled('skybox')) {
            this.#environment.updateFrameParams(scene.camera)
        }

        const afterUploads = performance.now()
        Profiler.sample('uploads', afterUploads - frameStart)

        this.#traversal.traverse(
            scene,
            this.#meshGpuData,
            scratchViewProjection
        )
        // joint palettes (jointWorld × inverseBind from the traversal
        // staging) and morph weights — one writeBuffer each
        this.#skinning.upload(this.#staging)
        // decal world boxes resolve from the same scene-tree matrices the
        // traversal just used, so decals on animated or simulated objects land
        // on this frame's poses
        this.#decalUploader.update(scene, scratchViewProjection)

        const afterTraverse = performance.now()
        Profiler.sample('traverse', afterTraverse - afterUploads)

        const commandEncoder = this.device.createCommandEncoder()
        this.#framePlan.setProfiling(Profiler.enabled)
        const shadow = lighting && this.#shadowCasters.frameTileCount > 0
        const culling =
            lighting &&
            (scene.pointLights.length > 0 || scene.spotLights.length > 0)
        const decals = this.#decalUploader.frameCount > 0
        const passes = this.#framePlan.resolve(shadow, culling, decals)
        this.#renderFrameContext.shadow = shadow
        this.#renderFrameContext.culling = culling
        this.#renderFrameContext.decals = decals
        const output = outputView ?? this.#context.getCurrentTextureView()
        this.#framePlan.setSwapchainView(output)
        this.#resetFrameResources(output)

        this.#framePlan.pipeline.beginFrame()
        try {
            for (let i = 0; i < passes.length; i++) {
                this.#renderFrameContext.timestampWrites =
                    this.#framePlan.timestampWrites(i)
                passes[i]!.encode?.(commandEncoder, this.#renderFrameContext)
            }
        } finally {
            this.#framePlan.pipeline.endFrame()
        }

        const gpuTimingThisFrame =
            this.#framePlan.queryCount > 0 && this.#gpuTimer.canResolveThisFrame
        if (gpuTimingThisFrame) {
            this.#gpuTimer.resolve(commandEncoder, this.#framePlan.queryCount)
        }

        const afterEncode = performance.now()
        Profiler.sample('encode', afterEncode - afterTraverse)

        this.device.queue.submit([commandEncoder.finish()])
        Profiler.sample('submit', performance.now() - afterEncode)

        if (gpuTimingThisFrame) {
            this.#gpuTimer.readTimestamps(passes)
        }
    }

    async captureImage(
        scene: IScene,
        options: IImageCaptureOptions
    ): Promise<Blob> {
        const { width, height, quality } = options
        const type = options.type ?? 'image/png'
        if (
            !Number.isInteger(width) ||
            !Number.isInteger(height) ||
            width <= 0 ||
            height <= 0
        ) {
            throw new RangeError('Capture dimensions must be positive integers')
        }
        const maxDimension = this.adapter.limits.maxTextureDimension2D
        if (width > maxDimension || height > maxDimension) {
            throw new RangeError(
                `Capture dimensions exceed maxTextureDimension2D (${maxDimension})`
            )
        }
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) {
            throw new TypeError(`Unsupported capture type '${type}'`)
        }
        if (
            quality !== undefined &&
            (!Number.isFinite(quality) || quality < 0 || quality > 1)
        ) {
            throw new RangeError('Capture quality must be in [0, 1]')
        }

        const canvas = this.#context.canvas
        const previousWidth = canvas.width
        const previousHeight = canvas.height
        const bytesPerRow = alignTo(width * 4, 256)
        const byteLength = bytesPerRow * height
        if (byteLength > this.device.limits.maxBufferSize) {
            throw new RangeError(
                'Capture exceeds the device maximum buffer size'
            )
        }

        let output: GPUTexture | undefined
        let readback: GPUBuffer | undefined
        let pixels: Uint8ClampedArray<ArrayBuffer> | undefined
        try {
            this.resize(width, height)
            scene.camera.resize(width, height)
            output = this.device.createTexture({
                label: 'offscreen image capture',
                size: [width, height],
                format: this.swapChainFormat,
                usage:
                    GPUTextureUsage.RENDER_ATTACHMENT |
                    GPUTextureUsage.COPY_SRC,
            })
            readback = this.device.createBuffer({
                label: 'offscreen image readback',
                size: byteLength,
                usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
            })

            this.render(scene, output.createView())
            const encoder = this.device.createCommandEncoder({
                label: 'offscreen image copy',
            })
            encoder.copyTextureToBuffer(
                { texture: output },
                { buffer: readback, bytesPerRow, rowsPerImage: height },
                [width, height]
            )
            this.device.queue.submit([encoder.finish()])
            await readback.mapAsync(GPUMapMode.READ)

            const source = new Uint8Array(readback.getMappedRange())
            pixels = new Uint8ClampedArray(width * height * 4)
            const rowBytes = width * 4
            for (let y = 0; y < height; y++) {
                pixels.set(
                    source.subarray(
                        y * bytesPerRow,
                        y * bytesPerRow + rowBytes
                    ),
                    y * rowBytes
                )
            }
            for (let i = 3; i < pixels.length; i += 4) {
                pixels[i] = 255
            }
            readback.unmap()
        } finally {
            readback?.destroy()
            output?.destroy()
            this.resize(previousWidth, previousHeight)
            scene.camera.resize(previousWidth, previousHeight)
        }

        const offscreen = new OffscreenCanvas(width, height)
        const context = offscreen.getContext('2d')
        if (!context || !pixels) {
            throw new Error('Failed to create the offscreen image encoder')
        }
        context.putImageData(new ImageData(pixels, width, height), 0, 0)
        return offscreen.convertToBlob({ type, quality })
    }

    /**
     * The camera's world matrix: its scene-tree ancestors' transforms
     * composed with its own local matrix; the local matrix alone when the
     * camera is not registered in the tree.
     */
    #cameraWorldMatrix(scene: IScene, dst: Mat4): Mat4 {
        return scene.objectManager.resolveWorldMatrix(scene.camera, dst)
    }

    // --- pass encoders (created once, referenced from the frame plan's list) ---

    #encodeGeometryPass = (commandEncoder: GPUCommandEncoder) => {
        const scene = this.#frameScene
        const meshData = scene.meshRenderDataStorage.data
        const pass = commandEncoder.beginRenderPass(
            this.#geometryVariant === 'unlit'
                ? this.#framePlan.unlitGeometryPassDescriptor
                : this.#framePlan.geometryPassDescriptor
        )

        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)

        const nodeParams = this.#traversal.batchNodeParamsBindGroup
        const offsets = this.#dynamicOffsets
        const batches = this.#traversal.drawBatches
        let lastMaterial: GPUBindGroup | null = null
        let lastPipeline: GPURenderPipeline | null = null

        for (let i = 0; i < this.#traversal.batchCount; i++) {
            const batch = batches[i]!
            const mesh = batch.meshes[0]!
            const entry = meshData.get(mesh.id)!
            offsets[0] = batch.index * NODE_INDEX_SLOT_SIZE
            pass.setBindGroup(1, nodeParams, offsets, 0, 1)
            if (entry.materialBindGroup !== lastMaterial) {
                pass.setBindGroup(2, entry.materialBindGroup)
                lastMaterial = entry.materialBindGroup
            }
            offsets[0] = entry.animSlotIndex * ANIM_DRAW_SLOT_SIZE
            pass.setBindGroup(3, entry.skinParamsBindGroup, offsets, 0, 1)
            if (entry.geometryPipeline !== lastPipeline) {
                pass.setPipeline(entry.geometryPipeline)
                lastPipeline = entry.geometryPipeline
            }
            this.#meshGpuData.encodeMesh(mesh, entry, pass, batch.meshes.length)
        }

        pass.end()
    }

    #encodeDecalPass = (commandEncoder: GPUCommandEncoder) => {
        const uploader = this.#decalUploader
        if (uploader.frameCount === 0) {
            return
        }
        // no depth attachment: the pass samples the G-buffer depth instead, so
        // out-of-box fragments are rejected in the shader (see decal.wgsl)
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.decalPassDescriptor
        )

        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)
        pass.setPipeline(this.#pipelines.decal)

        const offsets = this.#dynamicOffsets
        const decals = uploader.frameDecals
        let lastMaterial: GPUBindGroup | null = null
        for (let i = 0; i < uploader.frameCount; i++) {
            // slot i of the index buffer holds the value i, so the draw index
            // is also the dynamic-offset selector
            offsets[0] = i * DECAL_INDEX_SLOT_SIZE
            pass.setBindGroup(1, uploader.paramsBindGroup, offsets, 0, 1)
            const material = uploader.materialBindGroup(decals[i]!.material)
            if (material !== lastMaterial) {
                pass.setBindGroup(2, material)
                lastMaterial = material
            }
            pass.draw(DECAL_BOX_VERTICES)
        }

        pass.end()
    }

    #encodeShadowPass = (commandEncoder: GPUCommandEncoder) => {
        const scene = this.#frameScene
        const meshData = scene.meshRenderDataStorage.data
        // helper geometry (light gizmos) opts out of the atlas via castShadow,
        // so the caster list was filled during the traversal itself
        const shadowCasters = this.#shadowCasters
        // one pass over the whole atlas; each tile gets its viewport/scissor and
        // selects its caster entry via the dynamic bind-group offset
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.shadowPassDescriptor
        )

        const nodeParams = this.#traversal.nodeParamsBindGroup
        const offsets = this.#dynamicOffsets
        const meshes = this.#traversal.shadowCasters

        for (let t = 0; t < shadowCasters.frameTileCount; t++) {
            const tile = shadowCasters.frameTiles[t]!
            pass.setViewport(tile.x, tile.y, tile.size, tile.size, 0, 1)
            pass.setScissorRect(tile.x, tile.y, tile.size, tile.size)
            offsets[0] = tile.casterIndex * SHADOW_INDEX_SLOT_SIZE
            pass.setBindGroup(0, shadowCasters.dataBindGroup, offsets, 0, 1)
            const shadowDataOffset = (16 + tile.casterIndex * 96) / 4
            for (let i = 0; i < 16; i++) {
                scratchShadowViewProjection[i] =
                    this.#staging.shadowDataFloats[shadowDataOffset + i]!
            }
            this.#traversal.setShadowFrustum(scratchShadowViewProjection)

            // the caster list is sorted by shadow pipeline (the cache is keyed
            // by vertex format plus skinning/morph variant), so this rarely changes
            let lastPipeline: GPURenderPipeline | null = null
            for (let i = 0; i < meshes.length; i++) {
                const mesh = meshes[i]!
                if (!this.#traversal.isShadowVisible(mesh)) {
                    continue
                }
                const entry = meshData.get(mesh.id)!
                offsets[0] = entry.nodeIndex * NODE_INDEX_SLOT_SIZE
                pass.setBindGroup(1, nodeParams, offsets, 0, 1)
                offsets[0] = entry.animSlotIndex * ANIM_DRAW_SLOT_SIZE
                pass.setBindGroup(2, entry.skinParamsBindGroup, offsets, 0, 1)
                if (entry.shadowRenderPipeline !== lastPipeline) {
                    pass.setPipeline(entry.shadowRenderPipeline)
                    lastPipeline = entry.shadowRenderPipeline
                }
                this.#meshGpuData.encodeMeshShadow(mesh, entry, pass)
            }
        }

        pass.end()
    }

    #encodeCullingPass = (commandEncoder: GPUCommandEncoder) => {
        const pass = commandEncoder.beginComputePass(
            this.#framePlan.cullingPassDescriptor
        )

        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)
        pass.setBindGroup(1, this.#lightUploader.cullLightsBindGroup)
        pass.setBindGroup(2, this.#lightUploader.clusterComputeBindGroup)

        const cullingWorkgroups = this.#lightUploader.cullingWorkgroups
        pass.setPipeline(this.#pipelines.cullReset)
        pass.dispatchWorkgroups(cullingWorkgroups)
        // dispatches within a compute pass are ordered with memory barriers
        pass.setPipeline(this.#pipelines.cull)
        pass.dispatchWorkgroups(cullingWorkgroups)

        pass.end()
    }

    #encodeLightingPass = (commandEncoder: GPUCommandEncoder) => {
        this.#framePlan.lightingPassDescriptor.colorAttachments[0]!.view =
            this.#resourceView('scene.hdr')
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.lightingPassDescriptor
        )

        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)
        pass.setBindGroup(1, this.#targets.gBufferBindGroup)
        pass.setBindGroup(2, this.#lightUploader.lightsBindGroup)
        pass.setBindGroup(3, this.#lightingShadowBindGroup)
        pass.setPipeline(this.#pipelines.lighting)
        pass.draw(3) // fullscreen triangle

        pass.end()
    }

    #encodeSkyboxPass = (commandEncoder: GPUCommandEncoder) => {
        // composited into the HDR target so the post chain sees the sky and the
        // geometry/sky silhouette gets antialiased too
        this.#framePlan.skyboxPassDescriptor.colorAttachments[0]!.view =
            this.#resourceView('scene.hdr')
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.skyboxPassDescriptor
        )
        this.#environment.encodeSkybox(pass)
        pass.end()
    }

    #encodePostPass = (commandEncoder: GPUCommandEncoder) => {
        // exposure → ACES tonemap → sRGB; the debug channel views pass through
        // this shader untouched
        if (this.#framePlan.pipeline.isEnabled('fxaa')) {
            this.#framePlan.setPostOutputView(this.#resourceView('scene.ldr'))
        }
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.postPassDescriptor
        )

        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)
        pass.setBindGroup(1, this.#postInput(this.#resourceView('scene.hdr')))
        pass.setPipeline(this.#pipelines.post)
        pass.draw(3) // fullscreen triangle

        pass.end()
    }

    #encodePresentPass = (commandEncoder: GPUCommandEncoder) => {
        if (this.#framePlan.pipeline.isEnabled('fxaa')) {
            this.#framePlan.setPostOutputView(this.#resourceView('scene.ldr'))
        }
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.postPassDescriptor
        )
        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)
        pass.setBindGroup(
            1,
            this.#postInput(this.#resourceView('gbuffer.albedo'))
        )
        pass.setPipeline(
            this.#framePlan.pipeline.isEnabled('fxaa')
                ? this.#pipelines.presentLuma
                : this.#pipelines.present
        )
        pass.draw(3)
        pass.end()
    }

    #encodeFxaaPass = (commandEncoder: GPUCommandEncoder) => {
        const pass = commandEncoder.beginRenderPass(
            this.#framePlan.fxaaPassDescriptor
        )

        pass.setBindGroup(0, this.#framePlan.viewParamsBindGroup)
        pass.setBindGroup(1, this.#fxaaInput(this.#resourceView('scene.ldr')))
        pass.setPipeline(this.#pipelines.fxaa)
        pass.draw(3) // fullscreen triangle

        pass.end()
    }
}
