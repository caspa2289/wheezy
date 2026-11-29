import { type IRenderer } from '../Renderer'
import { type IScene } from '../Scene'
import { type IAudioManager } from '../audio'

export interface IEngine {
    scene?: IScene
    renderer: IRenderer
    audio: IAudioManager

    render: (time?: number) => void
    /** advances and renders the active scene once using seconds; does not schedule a frame */
    step: (dtSeconds?: number) => void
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
}
