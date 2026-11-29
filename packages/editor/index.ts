import { createAlbedoPipeline, initEngine } from '@wheezy/engine'
import { EditorApp } from './src/editor'

const canvas = document.getElementById('webgpu-canvas') as HTMLCanvasElement

const run = async () => {
    await initEngine({
        canvas,
        autoResize: true,
        pipeline: createAlbedoPipeline(),
    })

    const app = new EditorApp(canvas)
    await app.start()
}

run()
