import { initEngine } from '@wheezy/engine'
import { EditorApp } from './src/editor'

const canvas = document.getElementById('webgpu-canvas') as HTMLCanvasElement

const run = async () => {
    await initEngine({ canvas, autoResize: true })

    const app = new EditorApp(canvas)
    await app.start()
}

run()
