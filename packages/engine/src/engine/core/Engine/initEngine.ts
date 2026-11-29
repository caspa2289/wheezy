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
    pipeline,
}: IEngineProps): Promise<IEngine> => {
    if (isEngineReady()) {
        console.warn('Engine has already been instanced')
        return engine
    }

    try {
        const engineInstance = new Engine()
        await engineInstance.initRenderer(canvas, pipeline)
        engineInstance.initAudio()
        if (autoResize) {
            engineInstance.observeCanvas(canvas)
        }
        setEngineGlobals(engineInstance)
        Object.assign(window, { WheezyEngine: engineInstance })

        return engine
    } catch (err) {
        throw err
    }
}
