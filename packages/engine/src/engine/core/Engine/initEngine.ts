import { type IEngine, type IEngineProps } from '../../types'
import { engine, isEngineReady, setEngineGlobals } from '../globals'
import { Engine } from './Engine'

/**
 * Creates the Engine singleton (Renderer included) and publishes it through
 * the `engine` / `renderer` globals. The main entry point — call it once with
 * the target canvas before constructing any Scene. With `autoResize`, a
 * ResizeObserver keeps the rendering viewport locked to the canvas's CSS
 * size (device pixels).
 */
export const initEngine = async ({
    canvas,
    autoResize,
}: IEngineProps): Promise<IEngine> => {
    if (isEngineReady()) {
        console.warn('Engine has already been instanced')
        return engine
    }

    try {
        const engineInstance = new Engine()
        await engineInstance.initRenderer(canvas)
        engineInstance.initAudio()
        if (autoResize) {
            new ResizeObserver(() => {
                const dpr = window.devicePixelRatio || 1
                engineInstance.renderer.resize(
                    Math.max(1, Math.round(canvas.clientWidth * dpr)),
                    Math.max(1, Math.round(canvas.clientHeight * dpr))
                )
            }).observe(canvas)
        }
        setEngineGlobals(engineInstance)
        //FIXME: types
        ;(window as any).WheezyEngine = engineInstance

        return engine
    } catch (err) {
        alert(err)
        throw err
    }
}
