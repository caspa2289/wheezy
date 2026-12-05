import {
    type IScene,
    type IEngine,
    type IImageCaptureOptions,
    type IRenderer,
    type IAudioManager,
    type ISceneManager,
    type ISaveManager,
} from '../../types'
import { SceneManager } from '../SceneManager'
import { GameSession } from '../GameSession'
import { SaveManager } from '../SaveManager'
import { Renderer, type RenderPipeline } from '../Renderer'
import { Profiler } from '../Profiler'
import { clearEngineGlobals, setSceneGlobal } from '../globals'
import { AudioManager } from '../audio'

export class Engine implements IEngine {
    readonly audio: IAudioManager = new AudioManager()
    readonly session = new GameSession()
    readonly scenes: ISceneManager
    readonly saves: ISaveManager
    #renderer!: IRenderer
    #resizeObserver?: ResizeObserver
    #prevFrameTime = 0
    #frameHandle?: number
    #capturePromise?: Promise<Blob>
    #scene?: IScene
    #disposed = false

    constructor() {
        this.scenes = new SceneManager({
            get scene() {
                return undefined
            },
            setScene: (scene) => {
                this.scene = scene
            },
        })
        this.saves = new SaveManager(this.scenes, this.session, {
            projectId: 'wheezy',
        })
    }

    public async initRenderer(
        canvas: HTMLCanvasElement,
        pipeline?: RenderPipeline
    ) {
        this.#renderer = new Renderer({ canvas, pipeline })
        await this.#renderer.init()
        Profiler.start()
    }

    public initAudio() {
        this.audio.init()
    }

    /**
     * Keeps the render resolution locked to the canvas's CSS size in device
     * pixels (`clientWidth × devicePixelRatio`), via a ResizeObserver. Enabled
     * by `initEngine({ autoResize: true })`.
     *
     * This **overrides any manual `renderer.resize`** on the next layout
     * change. For a fixed high-resolution offscreen image, use `captureImage`
     * instead; its explicit dimensions are independent of this observer.
     *
     * The canvas must have a CSS size of its own: with none, `clientWidth`
     * follows the backing store, so this observer would feed `resize` its own
     * output.
     */
    public observeCanvas(canvas: HTMLCanvasElement) {
        this.#resizeObserver?.disconnect()
        this.#resizeObserver = new ResizeObserver(() => {
            const dpr = window.devicePixelRatio || 1
            this.renderer.resize(
                Math.max(1, Math.round(canvas.clientWidth * dpr)),
                Math.max(1, Math.round(canvas.clientHeight * dpr))
            )
        })
        this.#resizeObserver.observe(canvas)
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
        if (this.#disposed && scene) {
            throw new Error('Cannot activate a scene on a disposed engine')
        }
        this.#scene?.audio.deactivate()
        this.#scene = scene
        this.#prevFrameTime = 0
        if (scene) {
            this.renderer.applySceneEnvironment(scene.environment)
            scene.camera.resize(
                this.renderer.context.canvas.width,
                this.renderer.context.canvas.height
            )
            scene.audio.activate()
        }
        setSceneGlobal(scene)
    }

    public step(dtSeconds = 0) {
        const scene = this.#scene
        if (this.#disposed || this.#capturePromise || !scene) {
            return
        }
        scene.objectManager.beginFrame()
        const frameStart = performance.now()
        scene.onRender(dtSeconds)
        const afterSceneUpdate = performance.now()
        Profiler.sample('sceneUpdate', afterSceneUpdate - frameStart)

        scene.scripts.update(dtSeconds)
        scene.animations.update(dtSeconds)
        const afterAnimation = performance.now()
        Profiler.sample('animation', afterAnimation - afterSceneUpdate)

        scene.physics.update(dtSeconds)
        const afterPhysics = performance.now()
        Profiler.sample('physics', afterPhysics - afterAnimation)

        // decal lifetimes advance after the poses that may move their receivers
        scene.decals.update(dtSeconds)

        scene.audio.update()
        Profiler.sample('audio', performance.now() - afterPhysics)
        this.#renderer.render(scene)
    }

    public captureImage(options: IImageCaptureOptions): Promise<Blob> {
        if (this.#disposed) {
            return Promise.reject(new Error('Cannot capture a disposed engine'))
        }
        if (!this.#scene) {
            return Promise.reject(
                new Error('Cannot capture without an active scene')
            )
        }
        if (this.#capturePromise) {
            return Promise.reject(
                new Error('An image capture is already in progress')
            )
        }

        const resumeRendering = this.#frameHandle !== undefined
        if (this.#frameHandle !== undefined) {
            cancelAnimationFrame(this.#frameHandle)
            this.#frameHandle = undefined
        }
        this.#prevFrameTime = 0
        const scene = this.#scene
        const capture = (async () => {
            try {
                scene.objectManager.beginFrame()
                return await this.#renderer.captureImage(scene, options)
            } finally {
                this.#capturePromise = undefined
                if (resumeRendering && !this.#disposed) {
                    this.render()
                }
            }
        })()
        this.#capturePromise = capture
        return capture
    }

    public render(time = 0) {
        if (this.#disposed || this.#capturePromise) {
            return
        }
        if (this.#frameHandle === undefined) {
            this.#frameHandle = requestAnimationFrame((timestamp) => {
                this.#frameHandle = undefined
                this.render(timestamp)
            })
        }

        if (!this.scene) {
            this.#prevFrameTime = 0
            return
        }
        const frameDelta = time - this.#prevFrameTime
        const dtSeconds =
            this.#prevFrameTime && frameDelta > 0 ? frameDelta / 1000 : 0
        if (this.#prevFrameTime && frameDelta > 0) {
            Profiler.sample('frame', frameDelta)
            Profiler.sample('fps', 1000 / frameDelta)
        }
        this.#prevFrameTime = time
        this.step(dtSeconds)
    }

    public dispose() {
        if (this.#disposed) {
            return
        }
        this.#disposed = true
        if (this.#frameHandle !== undefined) {
            cancelAnimationFrame(this.#frameHandle)
            this.#frameHandle = undefined
        }
        const scene = this.#scene
        const managed = this.scenes.active === scene
        this.scenes.dispose()
        if (!managed) scene?.dispose()
        this.#resizeObserver?.disconnect()
        this.#resizeObserver = undefined
        this.audio.dispose()
        this.session.clear()
        this.#renderer.dispose()
        Profiler.despawn()
        clearEngineGlobals(this)
        Reflect.deleteProperty(window, 'WheezyEngine')
    }
}
