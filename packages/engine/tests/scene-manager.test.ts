import { describe, expect, test } from 'bun:test'
import { SceneManager } from '../src/engine/core/SceneManager/SceneManager'
import type {
    IScene,
    ISceneActivationContext,
    ISceneManagerHost,
    ISceneSnapshot,
} from '../src/engine/types'

interface FakeScene extends IScene {
    label: string
    disposed: boolean
    value: number
    restored?: number
    events: string[]
}

const deferred = <T>() => {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

const createHarness = () => {
    const hostEvents: string[] = []
    let active: IScene | undefined
    const host: ISceneManagerHost = {
        get scene() {
            return active
        },
        setScene(scene) {
            active = scene
            hostEvents.push(
                scene
                    ? `host-active:${(scene as FakeScene).label}`
                    : 'host-empty'
            )
        },
    }
    const manager = new SceneManager(host)
    const makeScene = (label: string): FakeScene => {
        const scene = {
            label,
            disposed: false,
            value: 0,
            events: [],
            audio: { deactivate() {} },
            activate(context: ISceneActivationContext) {
                scene.events.push(`activate:${context.resumed}`)
            },
            deactivate() {
                scene.events.push('deactivate')
            },
            dispose() {
                if (scene.disposed) throw new Error(`${label} disposed twice`)
                scene.disposed = true
                scene.events.push('dispose')
            },
        } as unknown as FakeScene
        Object.defineProperty(scene, 'persistence', {
            value: {
                captureState: () => ({ value: scene.value }),
                restoreState: (state: ISceneSnapshot) => {
                    scene.restored = (state as { value: number }).value
                    scene.value = scene.restored
                    scene.events.push('restore')
                },
            },
        })
        return scene
    }
    return { manager, makeScene, hostEvents, active: () => active }
}

describe('scene manager', () => {
    test('loads and activates a registered scene', async () => {
        const { manager, makeScene, active } = createHarness()
        const scene = makeScene('a')
        manager.register('a', { load: async () => scene })

        await manager.change('a', { data: { entry: 'start' } })

        expect(active()).toBe(scene)
        expect(manager.activeId).toBe('a')
        expect(scene.disposed).toBe(false)
        expect(scene.events).toEqual(['activate:false'])
    })

    test('snapshots and reconstructs a scene while preserving state', async () => {
        const { manager, makeScene, active } = createHarness()
        const scenes: FakeScene[] = []
        manager.register('a', {
            persistence: 'snapshot',
            load: async () => {
                const scene = makeScene(`a${scenes.length}`)
                scenes.push(scene)
                return scene
            },
        })
        manager.register('b', { load: async () => makeScene('b') })

        await manager.change('a')
        scenes[0]!.value = 42
        await manager.change('b')
        expect(scenes[0]!.disposed).toBe(true)
        await manager.change('a')

        expect(scenes).toHaveLength(2)
        expect(active()).toBe(scenes[1])
        expect(scenes[1]!.restored).toBe(42)
        expect(scenes[1]!.events[0]).toBe('restore')
    })

    test('suspends and resumes the same live scene without restarting it', async () => {
        const { manager, makeScene, active } = createHarness()
        const a = makeScene('a')
        let loads = 0
        manager.register('a', {
            persistence: 'suspend',
            load: async () => {
                loads++
                return a
            },
        })
        manager.register('b', { load: async () => makeScene('b') })

        await manager.change('a')
        await manager.change('b')
        expect(a.disposed).toBe(false)
        await manager.change('a')

        expect(loads).toBe(1)
        expect(active()).toBe(a)
        expect(a.events).toEqual([
            'activate:false',
            'deactivate',
            'activate:true',
        ])
    })

    test('keeps the outgoing scene active when loading fails', async () => {
        const { manager, makeScene, active } = createHarness()
        const a = makeScene('a')
        manager.register('a', { load: async () => a })
        manager.register('b', {
            load: async () => {
                throw new Error('broken scene')
            },
        })
        await manager.change('a')

        expect(manager.change('b')).rejects.toThrow('broken scene')
        await Promise.resolve()
        expect(active()).toBe(a)
        expect(manager.activeId).toBe('a')
        expect(a.disposed).toBe(false)
    })

    test('serializes overlapping transitions without mixing commits', async () => {
        const { manager, makeScene, active } = createHarness()
        const pending = deferred<IScene>()
        const a = makeScene('a')
        const b = makeScene('b')
        const c = makeScene('c')
        manager.register('a', { load: async () => a })
        manager.register('b', { load: () => pending.promise })
        manager.register('c', { load: async () => c })
        await manager.change('a')

        const toB = manager.change('b')
        const toC = manager.change('c')
        pending.resolve(b)
        await Promise.all([toB, toC])

        expect(active()).toBe(c)
        expect(b.events).toEqual(['activate:false', 'deactivate', 'dispose'])
        expect(manager.activeId).toBe('c')
    })

    test('reset mode reconstructs authored state and unload is idempotent', async () => {
        const { manager, makeScene } = createHarness()
        const scenes: FakeScene[] = []
        manager.register('a', {
            load: () => {
                const scene = makeScene(`a${scenes.length}`)
                scenes.push(scene)
                return scene
            },
        })
        manager.register('b', { load: () => makeScene('b') })
        await manager.change('a')
        scenes[0]!.value = 9
        await manager.change('b')
        await manager.change('a')
        expect(scenes).toHaveLength(2)
        expect(scenes[1]!.restored).toBeUndefined()
        expect(scenes[1]!.value).toBe(0)
        await manager.unload('a')
        await manager.unload('a')
        expect(manager.activeId).toBeUndefined()
        expect(scenes[1]!.disposed).toBe(true)
    })

    test('disposes a scene that finishes loading after manager shutdown', async () => {
        const { manager, makeScene } = createHarness()
        const pending = deferred<IScene>()
        const scene = makeScene('late')
        manager.register('a', { load: () => pending.promise })
        const loading = manager.change('a')
        await Promise.resolve()
        manager.dispose()
        pending.resolve(scene)
        expect(loading).rejects.toThrow('disposed')
        await Promise.resolve()
        expect(scene.disposed).toBe(true)
    })
})
