import { type Vec3 } from 'wgpu-matrix'
import { type RenderPipeline } from '../../../core/Renderer/RenderPipeline'
import { type IMesh, type ISkin } from '../Mesh'
import { type IScene } from '../Scene'
import type { ISceneEnvironment } from '../Scene'

// must stay in sync with the OUT_* constants in lighting.wgsl
export enum RENDER_OUTPUT_SOURCES {
    DEFAULT,
    ALBEDO,
    NORMAL,
    METALLIC,
    ROUGHNESS,
    OCCLUSION,
    EMISSION,
    DEPTH,
}

export type TRenderOutputSource = number
export type GeometryPipelineVariant = 'deferred' | 'unlit'

/** post-chain anti-aliasing mode; 'none' skips the FXAA pass entirely */
export type TAntiAliasing = 'none' | 'fxaa'
export type TImageCaptureType = 'image/png' | 'image/jpeg' | 'image/webp'

export interface IImageCaptureOptions {
    /** output width in pixels, independent of the visible canvas */
    width: number
    /** output height in pixels, independent of the visible canvas */
    height: number
    /** defaults to image/png */
    type?: TImageCaptureType
    /** JPEG/WebP quality in [0, 1]; ignored for PNG */
    quality?: number
}

export type TSkyboxBitmaps = [
    ImageBitmap,
    ImageBitmap,
    ImageBitmap,
    ImageBitmap,
    ImageBitmap,
    ImageBitmap,
]

export interface IRenderer {
    adapter: GPUAdapter
    device: GPUDevice
    context: GPUCanvasContext
    swapChainFormat: GPUTextureFormat
    depthTextureFormat: GPUTextureFormat
    ambientLightIntensity: number
    ambientLightColor: Vec3
    /** multiplied into the linear HDR lighting result before tonemapping */
    exposure: number
    antiAliasing: TAntiAliasing
    lightsBindGroupLayout: GPUBindGroupLayout

    outputSource: TRenderOutputSource
    pipeline: RenderPipeline
    /** decals drawn in the last frame (after frustum culling and the cap) */
    readonly decalDrawCount: number

    init: () => Promise<void>
    setPipeline: (
        pipeline: RenderPipeline,
        options?: { disposePrevious?: boolean }
    ) => void
    render: (scene: IScene) => void
    /** renders the current scene state once into an offscreen target and encodes it */
    captureImage: (
        scene: IScene,
        options: IImageCaptureOptions
    ) => Promise<Blob>
    setGeometryVariant: (variant: GeometryPipelineVariant) => void
    dispose: () => void
    buildRenderPipeline: (mesh: IMesh, scene: IScene) => void
    /**
     * releases one mesh's renderer-side GPU data and resets its
     * `isPipelineBuilt` (mesh removal / GameObject destruction)
     */
    releaseMesh: (mesh: IMesh, scene: IScene) => void
    /**
     * re-uploads one mesh's material parameter buffer (baseColorFactor,
     * metallic/roughness) after the material object was mutated in place —
     * the factors are baked at pipeline build, so live edits need this
     */
    updateMaterialParams: (mesh: IMesh, scene: IScene) => void
    /** releases every per-scene GPU resource the renderer tracks (scene disposal) */
    releaseScene: (scene: IScene) => void
    /**
     * releases one skin's joint-palette run and GPU views (single-model
     * removal — `Scene.destroyGameObject` calls this for skins whose
     * skeleton was destroyed)
     */
    releaseSkin: (skin: ISkin) => void
    /**
     * resizes the rendering viewport (device pixels): canvas backing store,
     * viewport-sized targets and bind groups, cluster grid, frame plan and
     * the last rendered scene's active camera projection
     */
    resize: (width: number, height: number) => void
    setSkyBoxTexture: (bitmaps: TSkyboxBitmaps) => void
    setDefaultSkyBoxTexture: () => Promise<void>
    applySceneEnvironment: (environment?: ISceneEnvironment) => void
}

export interface IRendererProps {
    canvas: HTMLCanvasElement
    pipeline?: RenderPipeline
}
