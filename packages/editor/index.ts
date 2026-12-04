import { createAlbedoPipeline, initEngine } from '@wheezy/engine'
import { EditorApp } from './src/editor'

const canvas = document.getElementById('webgpu-canvas') as HTMLCanvasElement

const run = async () => {
    await initEngine({
        canvas,
        // the editor drives resizing itself: EditorApp applies the user's
        // render-resolution choice on every layout change, which the engine's
        // own CSS×devicePixelRatio observer would otherwise overwrite
        autoResize: false,
        pipeline: createAlbedoPipeline(),
    })

    const app = new EditorApp(canvas)
    await app.start()
}

run()
