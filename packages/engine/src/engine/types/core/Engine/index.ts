import { type IRenderer } from '../Renderer'
import { type IScene } from '../Scene'

export interface IEngine {
    scene?: IScene
    renderer: IRenderer

    render: (time?: number) => void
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
