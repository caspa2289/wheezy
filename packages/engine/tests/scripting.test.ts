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
})
