import { describe, expect, test } from 'bun:test'
import { GameSession } from '../src/engine/core/GameSession/GameSession'
import { MemorySaveStore, SaveManager } from '../src/engine/core/SaveManager'
import { SceneManager } from '../src/engine/core/SceneManager/SceneManager'
import type { IScene, ISceneSnapshot } from '../src/engine/types'

interface FakeScene extends IScene {
    value: number
    restored?: number
    disposed: boolean
}

const fakeScene = (): FakeScene => {
    const scene = {
        value: 0,
        disposed: false,
        persistence: {
            captureState: () => ({ value: scene.value }),
            restoreState: (state: ISceneSnapshot) => {
                scene.restored = (state as { value: number }).value
                scene.value = scene.restored
            },
        },
        dispose() {
            scene.disposed = true
        },
    } as unknown as FakeScene
    return scene
}

const harness = () => {
    let active: IScene | undefined
    const scenes = new SceneManager({
        get scene() {
            return active
        },
        setScene(scene) {
            active = scene
        },
    })
    const session = new GameSession()
    const store = new MemorySaveStore()
    const saves = new SaveManager(scenes, session, {
        projectId: 'game',
        projectVersion: '1',
        store,
    })
    return { scenes, session, store, saves }
}

describe('game session and save manager', () => {
    test('clones session values at the boundary', () => {
        const session = new GameSession()
        const inventory = { items: ['key'] }
        session.set('inventory', inventory)
        inventory.items.push('potion')
        expect(session.get('inventory')).toEqual({ items: ['key'] })

        const copy = session.get<typeof inventory>('inventory')!
        copy.items.push('shield')
        expect(session.get('inventory')).toEqual({ items: ['key'] })
    })

    test('round-trips active and visited scene state through a save slot', async () => {
        const { scenes, session, saves } = harness()
        const created: FakeScene[] = []
        scenes.register('a', {
            persistence: 'snapshot',
            load: () => {
                const scene = fakeScene()
                created.push(scene)
                return scene
            },
        })
        scenes.register('b', { load: () => fakeScene() })
        await scenes.change('a')
        created[0]!.value = 42
        session.set('quest', { complete: true })
        await saves.save('slot')

        await scenes.change('b')
        await scenes.change('a')
        created[1]!.value = 99
        session.set('quest', { complete: false })
        await saves.load('slot')

        expect(scenes.activeId).toBe('a')
        expect((scenes.active as FakeScene).value).toBe(42)
        expect(session.get('quest')).toEqual({ complete: true })
        expect(await saves.list()).toHaveLength(1)
    })

    test('rejects incompatible saves without replacing the current session', async () => {
        const { scenes, session, saves, store } = harness()
        scenes.register('a', { load: () => fakeScene() })
        await scenes.change('a')
        session.set('value', 7)
        await store.write('bad', {
            format: 'wheezy-save/1',
            projectId: 'other-game',
            projectVersion: '1',
            createdAt: new Date(0).toISOString(),
            activeSceneId: 'a',
            session: {},
            scenes: {},
        })

        expect(saves.load('bad')).rejects.toThrow('project')
        await Promise.resolve()
        expect(scenes.activeId).toBe('a')
        expect(session.get('value')).toBe(7)
    })
})
