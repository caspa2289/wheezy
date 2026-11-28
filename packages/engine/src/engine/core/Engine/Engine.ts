import {
    type IScene,
    type IEngine,
    type IRenderer,
    type IAudioManager,
} from '../../types'
import { Renderer } from '../Renderer'
import { Profiler } from '../Profiler'
import { setSceneGlobal } from '../globals'
import { AudioManager } from '../audio'

export class Engine implements IEngine {
    readonly audio: IAudioManager = new AudioManager()
    #renderer!: IRenderer

    #prevFrameTime: number = 0

    #frameScheduled = false

    #scene?: IScene

    public async initRenderer(canvas: HTMLCanvasElement) {
        this.#renderer = new Renderer({ canvas })
        await this.#renderer.init()
        Profiler.start()
    }

    public initAudio() {
        this.audio.init()
    }

    get renderer() {
        return this.#renderer
    }

    get scene() {
        return this.#scene
    }

    set scene(scene: IScene | undefined) {
        if (this.#scene === scene) {
            return
        }
        this.#scene?.audio.deactivate()
        this.#scene = scene
        scene?.audio.activate()
        setSceneGlobal(scene)
    }

    public render(time: number = 0) {
        if (!this.scene) return

        // scheduled before the frame body, and at most one callback outstanding:
        // an exception in a scene's onRender or in the renderer must not kill the
        // loop (a dead chain looks like a frozen tab with one console error), and
        // an external render() call must not start a second chain
        if (!this.#frameScheduled) {
            this.#frameScheduled = true
            requestAnimationFrame((t: number) => {
                this.#frameScheduled = false
                this.render(t)
            })
        }

        const frameDelta = time - this.#prevFrameTime
        // the first rAF frame's delta spans everything since page load
        // (prevFrameTime is still 0), which would hand every time system a
        // dt of seconds — treat it like the initial render(0) frame instead.
        // Negative deltas happen when render() is called manually with the
        // default time=0 mid-session (scene switches) — clamping to 0 keeps
        // accumulators (physics substeps, playheads) from winding backwards
        const dt = this.#prevFrameTime && frameDelta > 0 ? frameDelta / 100 : 0
        if (this.#prevFrameTime && frameDelta > 0) {
            Profiler.sample('frame', frameDelta)
            Profiler.sample('fps', 1000 / frameDelta)
        }
        this.#prevFrameTime = time

        this.#renderer.render(dt, this.scene)
    }
}
