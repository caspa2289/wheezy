import { describe, expect, test } from 'bun:test'
import { mat4ToQuat, quatToMat4 } from '../src/engine/core/physics/pose'
import { composeTRS } from '../src/engine/core/animation/trs'

describe('physics pose conversion', () => {
    test('preserves rigid pose through matrix and quaternion conversion', () => {
        const q = new Float32Array([0.2, 0.3, 0.1, 0.927])
        const length = Math.hypot(...q)
        for (let i = 0; i < q.length; i++) q[i] = q[i]! / length
        const matrix = new Float32Array(16)
        composeTRS(
            new Float32Array([3, -2, 5]),
            q,
            new Float32Array([2, 2, 2]),
            matrix
        )
        const actualQ: number[] = []
        quatToMat4(mat4ToQuat(matrix, actualQ), [3, -2, 5], matrix)
        const expected = new Float32Array(16)
        composeTRS(
            new Float32Array([3, -2, 5]),
            q,
            new Float32Array([1, 1, 1]),
            expected
        )
        for (let i = 0; i < 16; i++)
            expect(matrix[i]!).toBeCloseTo(expected[i]!, 4)
    })
})
