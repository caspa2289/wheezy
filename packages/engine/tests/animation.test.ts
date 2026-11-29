import { describe, expect, test } from 'bun:test'
import { AnimationClip } from '../src/engine/core/animation/AnimationClip'
import { GameObject } from '../src/engine/core/GameObject'
import { composeTRS, decomposeTRS } from '../src/engine/core/animation/trs'

const closeArray = (actual: Float32Array, expected: number[]) => {
    expect(actual.length).toBe(expected.length)
    for (let i = 0; i < expected.length; i++) {
        expect(actual[i]!).toBeCloseTo(expected[i]!, 5)
    }
}

describe('animation', () => {
    test('samples linear tracks with binary search', () => {
        const target = new GameObject()
        const clip = new AnimationClip({
            name: 'move',
            tracks: [
                {
                    target,
                    path: 'translation',
                    times: [0, 1, 3],
                    values: [0, 0, 0, 1, 2, 3, 3, 6, 9],
                },
            ],
        })
        const out = new Float32Array(3)
        AnimationClip.sample(clip.tracks[0]!, 2, out)
        closeArray(out, [2, 4, 6])
        expect(clip.duration).toBe(3)
    })

    test('uses the shortest rotation arc', () => {
        const target = new GameObject()
        const clip = new AnimationClip({
            name: 'rotate',
            tracks: [
                {
                    target,
                    path: 'rotation',
                    times: [0, 1],
                    values: [0, 0, 0, 1, 0, 0, 0, -1],
                },
            ],
        })
        const out = new Float32Array(4)
        AnimationClip.sample(clip.tracks[0]!, 0.5, out)
        closeArray(out, [0, 0, 0, 1])
    })

    test('TRS decomposition survives a scaled quaternion round trip', () => {
        const t = new Float32Array([2, 3, 4])
        const angle = 0.6
        const q = new Float32Array([
            0,
            Math.sin(angle / 2),
            0,
            Math.cos(angle / 2),
        ])
        const s = new Float32Array([2, 3, 4])
        const matrix = new Float32Array(16)
        composeTRS(t, q, s, matrix)
        const actualT = new Float32Array(3)
        const actualQ = new Float32Array(4)
        const actualS = new Float32Array(3)
        decomposeTRS(matrix, actualT, actualQ, actualS)
        closeArray(actualT, [2, 3, 4])
        closeArray(actualQ, Array.from(q))
        closeArray(actualS, [2, 3, 4])
    })
})
