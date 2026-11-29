import { describe, expect, test } from 'bun:test'
import { GameObject } from '../src/engine/core/GameObject'
import { ScriptComponent } from '../src/engine/core/scripting/ScriptComponent'
import { ScriptSystem } from '../src/engine/core/scripting/ScriptSystem'
import { type IScene } from '../src/engine/types'

describe('script system', () => {
    test('supports self-removal without snapshots or skipping the next record', () => {
        const scene = {} as IScene
        const system = new ScriptSystem(scene)
        const calls: string[] = []
        let first: ScriptComponent

        class First {
            onUpdate() {
                calls.push('first')
                first.destroy()
            }
        }
        class Second {
            onStart() {
                calls.push('start-second')
            }
            onUpdate() {
                calls.push('second')
            }
        }
        first = new ScriptComponent(new GameObject(), system, First)
        new ScriptComponent(new GameObject(), system, Second)

        system.update(0.016)
        expect(calls).toEqual(['first', 'start-second', 'second'])
        expect(system.instanceOf(first)).toBeUndefined()
        system.update(0.016)
        expect(calls).toEqual(['first', 'start-second', 'second', 'second'])
    })

    test('does not start components registered during an update until the next frame', () => {
        const system = new ScriptSystem({} as IScene)
        const calls: string[] = []
        let added = false
        class First {
            onUpdate() {
                calls.push('first')
                if (!added) {
                    added = true
                    new ScriptComponent(new GameObject(), system, Second)
                }
            }
        }
        class Second {
            onUpdate() {
                calls.push('second')
            }
        }
        new ScriptComponent(new GameObject(), system, First)
        system.update(0.016)
        expect(calls).toEqual(['first'])
        system.update(0.016)
        expect(calls).toEqual(['first', 'first', 'second'])
        system.dispose()
    })

    test('restores script state before start and preserves it across activation', () => {
        const calls: string[] = []
        class Stateful {
            value = 0
            loadState(state: unknown) {
                this.value = (state as { value: number }).value
                calls.push(`load:${this.value}`)
            }
            onStart() {
                calls.push(`start:${this.value}`)
            }
            onSceneActivate({ resumed }: { resumed: boolean }) {
                calls.push(`activate:${resumed}`)
            }
            onSceneDeactivate() {
                calls.push('deactivate')
            }
        }
        const system = new ScriptSystem({} as IScene)
        const component = new ScriptComponent(
            new GameObject(),
            system,
            Stateful
        )
        system.setState(component, { value: 42 })
        system.activate({ resumed: false })
        system.deactivate()
        system.activate({ resumed: true })

        expect(calls).toEqual([
            'load:42',
            'start:42',
            'activate:false',
            'deactivate',
            'activate:true',
        ])
        system.dispose()
    })
})
