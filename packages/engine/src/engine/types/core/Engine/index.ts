import { type IImageCaptureOptions, type IRenderer } from '../Renderer'
import { type RenderPipeline } from '../../../core/Renderer/RenderPipeline'
import { type IScene } from '../Scene'
import { type IAudioManager } from '../audio'
import type { ISceneManager } from '../SceneManager'
import type { IGameSession } from '../GameSession'
import type { ISaveManager } from '../SaveManager'

export interface IEngine {
    scene?: IScene
    renderer: IRenderer
    audio: IAudioManager
    readonly scenes: ISceneManager
    readonly session: IGameSession
    readonly saves: ISaveManager

    render: (time?: number) => void
    /** advances and renders the active scene once using seconds; does not schedule a frame */
    step: (dtSeconds?: number) => void
    /**
     * captures the active scene's current state at an explicit resolution without
     * advancing simulation or scheduling a frame; pauses/resumes an active loop
     */
    captureImage: (options: IImageCaptureOptions) => Promise<Blob>
    dispose: () => void
}

export interface IEngineProps {
    canvas: HTMLCanvasElement
    /**
     * observe the canvas's CSS size and call `renderer.resize` (device
     * pixels, via devicePixelRatio) whenever it changes — off by default so
     * fixed-size embeds keep the historical size-once behavior
     */
    autoResize?: boolean
    /** defaults to the built-in deferred lighting pipeline */
    pipeline?: RenderPipeline
}
