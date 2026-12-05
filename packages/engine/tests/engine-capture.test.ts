import {
    afterAll,
    beforeEach,
    describe,
    expect,
    mock,
    spyOn,
    test,
} from 'bun:test'
import type { IImageCaptureOptions, IScene } from '../src/engine/types'

let nextFrameHandle = 0
const frameCallbacks = new Map<number, FrameRequestCallback>()
const requestFrame = mock((callback: FrameRequestCallback) => {
    const handle = ++nextFrameHandle
    frameCallbacks.set(handle, callback)
    return handle
})
const cancelFrame = mock((handle: number) => {
    frameCallbacks.delete(handle)
})
const originalRequestFrame = globalThis.requestAnimationFrame
const originalCancelFrame = globalThis.cancelAnimationFrame
const canvas = { width: 320, height: 180 }

Object.assign(globalThis, {
    window: globalThis,
    requestAnimationFrame: requestFrame,
    cancelAnimationFrame: cancelFrame,
})

const { Renderer } = await import('../src/engine/core/Renderer/Renderer')
const { Engine } = await import('../src/engine/core/Engine/Engine')
const { Profiler } = await import('../src/engine/core/Profiler')
const contextDescriptor = Object.getOwnPropertyDescriptor(
    Renderer.prototype,
    'context'
)
Object.defineProperty(Renderer.prototype, 'context', {
    configurable: true,
    get: () => ({ canvas }),
})

const initSpy = spyOn(Renderer.prototype, 'init').mockImplementation(
    async () => {}
)
const captureSpy = spyOn(Renderer.prototype, 'captureImage').mockImplementation(
    async () => new Blob(['image'], { type: 'image/png' })
)
const renderSpy = spyOn(Renderer.prototype, 'render').mockImplementation(
    () => {}
)
const disposeSpy = spyOn(Renderer.prototype, 'dispose').mockImplementation(
    () => {}
)
spyOn(Renderer.prototype, 'applySceneEnvironment').mockImplementation(() => {})

afterAll(() => {
    mock.restore()
    if (contextDescriptor) {
        Object.defineProperty(Renderer.prototype, 'context', contextDescriptor)
    }
    Object.assign(globalThis, {
        requestAnimationFrame: originalRequestFrame,
        cancelAnimationFrame: originalCancelFrame,
    })
})

const createScene = () => {
    const scene = {
        objectManager: { beginFrame: mock(() => {}) },
        camera: { resize: mock(() => {}) },
        environment: undefined,
        onRender: mock(() => {}),
        scripts: { update: mock(() => {}) },
        animations: { update: mock(() => {}) },
        physics: { update: mock(() => {}) },
        decals: { update: mock(() => {}) },
        audio: {
            activate: mock(() => {}),
            deactivate: mock(() => {}),
            update: mock(() => {}),
        },
        dispose: mock(() => {}),
    }
    return scene as unknown as IScene
}

const options: IImageCaptureOptions = {
    width: 1920,
    height: 1080,
}

describe('engine image capture', () => {
    beforeEach(() => {
        frameCallbacks.clear()
        requestFrame.mockClear()
        cancelFrame.mockClear()
        initSpy.mockClear()
        captureSpy.mockClear()
        renderSpy.mockClear()
        disposeSpy.mockClear()
        captureSpy.mockImplementation(
            async () => new Blob(['image'], { type: 'image/png' })
        )
        Profiler.enabled = false
    })

    test('renders the current scene once without advancing or scheduling', async () => {
        const engine = new Engine()
        await engine.initRenderer({} as HTMLCanvasElement)
        await expect(engine.captureImage(options)).rejects.toThrow(
            'without an active scene'
        )

        const scene = createScene()
        engine.scene = scene
        const image = await engine.captureImage(options)

        expect(image.type).toBe('image/png')
        expect(captureSpy).toHaveBeenCalledTimes(1)
        expect(captureSpy).toHaveBeenCalledWith(scene, options)
        expect(scene.objectManager.beginFrame).toHaveBeenCalledTimes(1)
        expect(scene.onRender).not.toHaveBeenCalled()
        expect(scene.scripts.update).not.toHaveBeenCalled()
        expect(requestFrame).not.toHaveBeenCalled()
        engine.dispose()
    })

    test('rejects concurrent captures', async () => {
        const engine = new Engine()
        await engine.initRenderer({} as HTMLCanvasElement)
        engine.scene = createScene()
        let finish!: (image: Blob) => void
        captureSpy.mockImplementation(
            () => new Promise<Blob>((resolve) => (finish = resolve))
        )

        const first = engine.captureImage(options)
        await expect(engine.captureImage(options)).rejects.toThrow(
            'already in progress'
        )
        finish(new Blob(['image'], { type: 'image/png' }))
        await first
        expect(captureSpy).toHaveBeenCalledTimes(1)
        engine.dispose()
    })

    test('pauses and resumes an existing render loop', async () => {
        const engine = new Engine()
        await engine.initRenderer({} as HTMLCanvasElement)
        engine.render()
        expect(frameCallbacks.size).toBe(1)
        engine.scene = createScene()

        await engine.captureImage(options)
        expect(cancelFrame).toHaveBeenCalledTimes(1)
        expect(captureSpy).toHaveBeenCalledTimes(1)
        expect(renderSpy).toHaveBeenCalledTimes(1)
        expect(frameCallbacks.size).toBe(1)
        engine.dispose()
    })
})
