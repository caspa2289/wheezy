import { type Mat4, type Vec3 } from 'wgpu-matrix'

/**
 * Frustum plane extraction + sphere test, shared by the scene traversal
 * (mesh draw lists) and the decal uploader (decal boxes). Extracted from
 * SceneTraversal so both consumers cull with identical planes.
 *
 * Planes are 6 reusable Float32Array(4) in Gribb-Hartmann order
 * (left, right, bottom, top, near, far), normalized, with the signed distance
 * to a point in `plane[0..2]·p + plane[3]`.
 */
export function extractFrustumPlanes(matrix: Mat4, planes: Float32Array[]) {
    for (let i = 0; i < 6; i++) {
        const column = i >> 1
        const sign = i % 2 === 0 ? 1 : -1
        const plane = planes[i]!
        plane[0] = matrix[3]! + sign * matrix[column]!
        plane[1] = matrix[7]! + sign * matrix[4 + column]!
        plane[2] = matrix[11]! + sign * matrix[8 + column]!
        plane[3] = matrix[15]! + sign * matrix[12 + column]!
        const inverseLength =
            1 / Math.max(1e-8, Math.hypot(plane[0]!, plane[1]!, plane[2]!))
        plane[0] = plane[0]! * inverseLength
        plane[1] = plane[1]! * inverseLength
        plane[2] = plane[2]! * inverseLength
        plane[3] = plane[3]! * inverseLength
    }
}

/**
 * Conservative sphere test. A non-finite radius (skinned/morph meshes have no
 * static bounds) always passes, matching the traversal's behavior.
 */
export function sphereInFrustum(
    planes: Float32Array[],
    center: Vec3,
    radius: number
): boolean {
    if (!Number.isFinite(radius)) {
        return true
    }
    for (let i = 0; i < planes.length; i++) {
        const plane = planes[i]!
        const distance =
            plane[0]! * center[0]! +
            plane[1]! * center[1]! +
            plane[2]! * center[2]! +
            plane[3]!
        if (distance < -radius) {
            return false
        }
    }
    return true
}

export const createFrustumPlanes = () =>
    Array.from({ length: 6 }, () => new Float32Array(4))
