import { describe, expect, test } from 'bun:test'
import { PhysicsSystem } from '../src/engine/core/physics/PhysicsSystem'
import { type IPhysicsBackend } from '../src/engine/types'
import { vec3 } from 'wgpu-matrix'

describe('physics system', () => {
    test('initializes query structures without stepping the simulation', async () => {
        let steps = 0
        let refreshes = 0
        const backend = {
            async init() {},
            createWorld() {},
            destroyWorld() {},
            refreshQueries() {
                refreshes++
            },
            step() {
                steps++
            },
            castRay() {
                return undefined
            },
        } as unknown as IPhysicsBackend
        const physics = new PhysicsSystem(backend)
        await physics.init()

        expect(
            physics.raycast(vec3.create(), vec3.create(0, -1, 0), 10)
        ).toBeUndefined()
        expect(refreshes).toBe(1)
        expect(steps).toBe(0)
        physics.dispose()
    })
})
