import { type IScene } from '@wheezy/engine'
import { mat4, vec3, vec4, type Mat4, type Vec3 } from 'wgpu-matrix'

/**
 * Mouse-position → world-ray unprojection through the active camera's
 * `inverse(projection × view)`. Shared by the Picker (object picking) and
 * the TransformGizmo (handle dragging). Returns null for positions outside
 * the NDC square — out-of-frustum unprojection is ill-defined there.
 */

const scratchViewProj = mat4.identity() as Mat4
const scratchInverse = mat4.identity() as Mat4
const scratchNear = vec4.create()
const scratchFar = vec4.create()

export interface IScreenRay {
    origin: Vec3
    /** unit length */
    direction: Vec3
}

export function screenRay(
    scene: IScene,
    canvas: HTMLCanvasElement,
    clientX: number,
    clientY: number,
    out: IScreenRay
): IScreenRay | null {
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) {
        return null
    }
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2
    if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) {
        return null
    }

    const camera = scene.camera
    mat4.multiply(camera.projectionMatrix, camera.view, scratchViewProj)
    mat4.inverse(scratchViewProj, scratchInverse)

    vec4.set(ndcX, ndcY, -1, 1, scratchNear)
    vec4.transformMat4(scratchNear, scratchInverse, scratchNear)
    vec4.set(ndcX, ndcY, 1, 1, scratchFar)
    vec4.transformMat4(scratchFar, scratchInverse, scratchFar)
    if (scratchNear[3] === 0 || scratchFar[3] === 0) {
        return null
    }

    vec3.set(
        scratchNear[0]! / scratchNear[3]!,
        scratchNear[1]! / scratchNear[3]!,
        scratchNear[2]! / scratchNear[3]!,
        out.origin
    )
    const farX = scratchFar[0]! / scratchFar[3]!
    const farY = scratchFar[1]! / scratchFar[3]!
    const farZ = scratchFar[2]! / scratchFar[3]!
    vec3.set(
        farX - out.origin[0]!,
        farY - out.origin[1]!,
        farZ - out.origin[2]!,
        out.direction
    )
    if (vec3.len(out.direction) < 1e-9) {
        return null
    }
    vec3.normalize(out.direction, out.direction)
    return out
}
