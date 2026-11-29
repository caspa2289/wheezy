import { describe, expect, test } from 'bun:test'
import { GameObject } from '../src/engine/core/GameObject'
import { ObjectManager } from '../src/engine/core/ObjectManager'
import { Transform } from '../src/engine/core/Transform'
import { mat4, vec3 } from 'wgpu-matrix'

const translated = (x: number, y: number, z: number) =>
    mat4.translation(vec3.create(x, y, z))

describe('scene graph', () => {
    test('resolves ancestor transforms and updates paths after reparenting', () => {
        const manager = new ObjectManager()
        const root = new GameObject()
        const parent = new GameObject()
        const child = new GameObject()
        const other = new GameObject()
        manager.addObject(root)
        new Transform(root, mat4.identity())
        new Transform(parent, translated(2, 0, 0))
        new Transform(child, translated(0, 3, 0))
        new Transform(other, translated(0, 0, 4))
        manager.addObject(parent, root)
        manager.addObject(child, parent)
        manager.addObject(other, root)

        expect(
            Array.from(manager.resolveWorldMatrix(child, mat4.create())).slice(
                12,
                15
            )
        ).toEqual([2, 3, 0])

        manager.reparentObject(child, other)
        manager.reparentObject(child, other)
        const world = manager.resolveWorldMatrix(child, mat4.create())
        expect(Array.from(world.slice(12, 15))).toEqual([0, 3, 4])
        expect(manager.getObjectPath(child)).toEqual([
            root.id,
            other.id,
            child.id,
        ])
    })

    test('rejects cycles and reuses cached world matrices within a frame', () => {
        const manager = new ObjectManager()
        const root = new GameObject()
        const parent = new GameObject()
        const child = new GameObject()
        manager.addObject(root)
        manager.addObject(parent, root)
        manager.addObject(child, parent)
        new Transform(parent, translated(2, 0, 0))
        new Transform(child, translated(0, 3, 0))
        manager.beginFrame()

        const first = manager.resolveWorldMatrix(child, mat4.create())
        const second = manager.resolveWorldMatrix(child, mat4.create())
        expect(Array.from(second.slice(12, 15))).toEqual([2, 3, 0])
        expect(first).not.toBe(second)
        expect(() => manager.reparentObject(root, child)).toThrow('cycle')
    })

    test('destroys a whole subtree and removes every position record', () => {
        const manager = new ObjectManager()
        const root = new GameObject()
        const parent = new GameObject()
        const child = new GameObject()
        manager.addObject(root)
        manager.addObject(parent, root)
        manager.addObject(child, parent)

        manager.destroyObject(parent)
        expect(manager.getObjectPath(parent)).toBeNull()
        expect(manager.getObjectPath(child)).toBeNull()
        expect(manager.sceneTree.nodes.has(parent.id)).toBe(false)
    })
})
