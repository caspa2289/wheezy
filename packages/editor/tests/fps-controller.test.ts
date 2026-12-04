import { expect, test } from 'bun:test'
import { mat4, vec4 } from 'wgpu-matrix'
import { GameObject } from '../../engine/src/engine/core/GameObject/GameObject'
import { Transform } from '../../engine/src/engine/core/Transform/Transform'
import { PerspectiveCamera } from '../../engine/src/engine/core/cameras/PerspectiveCamera/PerspectiveCamera'
import { type ICharacterController } from '../../engine/src/engine/types'
import { FPSController } from '../src/runtime/gameplay/FPSController'
import { generateApp } from '../scripts/codegen'
import { type ISceneDocument } from '../src/runtime/document/types'

const closeMatrix = (
    actual: ArrayLike<number>,
    expected: ArrayLike<number>
) => {
    for (let i = 0; i < expected.length; i++) {
        expect(
            Math.abs(actual[i]! - expected[i]!),
            `matrix index ${i}`
        ).toBeLessThan(0.000001)
    }
}

const atPlayerHeight = (matrix: Float32Array) =>
    mat4.setTranslation(matrix, [0, 2, 0])

const createRig = () => {
    const gameObject = new GameObject()
    new Transform(gameObject)
    gameObject.transform.position = vec4.create(0, 2, 0, 1)
    const camera = new PerspectiveCamera({
        canvasWidth: 800,
        canvasHeight: 600,
    })
    let moves = 0
    const character = {
        move() {
            moves++
            return true
        },
    } as unknown as ICharacterController
    const controller = new FPSController({
        canvas: new EventTarget() as HTMLCanvasElement,
        gameObject,
        camera,
        character,
    })
    return { gameObject, camera, controller, moves: () => moves }
}

test('grounded FPS look keeps the capsule upright while pitching the camera', () => {
    const previousWindow = globalThis.window
    ;(globalThis as any).window = new EventTarget()
    const { gameObject, camera, controller, moves } = createRig()
    try {
        controller.analogX = 100
        controller.analogY = 100
        controller.update(0.01)

        closeMatrix(
            gameObject.transform.matrix,
            atPlayerHeight(mat4.rotationY(-0.5))
        )
        closeMatrix(camera.matrix, mat4.rotationX(-0.5))
        expect(Array.from(gameObject.transform.position)).toEqual([0, 2, 0, 1])
        expect(moves()).toBe(1)

        controller.analogX = -100
        controller.analogY = -100
        controller.update(0.01)

        closeMatrix(
            gameObject.transform.matrix,
            atPlayerHeight(mat4.identity())
        )
        closeMatrix(camera.matrix, mat4.identity())
        expect(Array.from(gameObject.transform.position)).toEqual([0, 2, 0, 1])
        expect(moves()).toBe(2)
    } finally {
        controller.destroy()
        if (previousWindow) {
            ;(globalThis as any).window = previousWindow
        } else {
            delete (globalThis as any).window
        }
    }
})

test('exported grounded controllers receive the active perspective camera', () => {
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    const document = {
        nodes: [
            {
                id: 'player',
                name: 'Player',
                parent: null,
                transform: { matrix },
                components: [{ type: 'characterController' }],
            },
            {
                id: 'camera',
                name: 'Camera',
                parent: 'player',
                transform: { matrix },
                components: [
                    {
                        type: 'camera',
                        active: true,
                        fov: 72,
                        zNear: 0.1,
                        zFar: 1000,
                    },
                ],
            },
        ],
    } as unknown as ISceneDocument

    const { main } = generateApp(document)
    expect(main).toContain('scene.camera = camera')
    expect(main).toContain(
        'playerFps.camera = scene.camera as PerspectiveCamera'
    )
    expect(main.indexOf('scene.camera = camera')).toBeLessThan(
        main.indexOf('playerFps.camera = scene.camera as PerspectiveCamera')
    )
})

test('leaving grounded mode restores camera-local pitch ownership', () => {
    const previousWindow = globalThis.window
    ;(globalThis as any).window = new EventTarget()
    const { gameObject, camera, controller } = createRig()
    try {
        controller.analogY = 100
        controller.update(0.01)
        controller.character = undefined
        controller.update(0.01)

        closeMatrix(
            gameObject.transform.matrix,
            atPlayerHeight(mat4.rotationX(-0.5))
        )
        closeMatrix(camera.matrix, mat4.identity())
    } finally {
        controller.destroy()
        if (previousWindow) {
            ;(globalThis as any).window = previousWindow
        } else {
            delete (globalThis as any).window
        }
    }
})
