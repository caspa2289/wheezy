import { type Mat4 } from 'wgpu-matrix'

/**
 * Pose conversion helpers for the physics boundary. Bodies carry a rigid
 * translation + unit quaternion; engine Transforms carry a column-major mat4
 * (which may include scale — the physics side only ever sees/produces the
 * rigid part; the PhysicsSystem re-applies the creation-time per-axis local
 * scale around the write-back itself).
 */

/**
 * Extracts the rotation of a column-major mat4 as a quaternion (xyzw),
 * normalizing the basis columns first so uniformly scaled matrices work.
 * Writes into `out` and returns it.
 */
export function mat4ToQuat(m: Mat4, out: number[]): number[] {
    const sx = Math.hypot(m[0]!, m[1]!, m[2]!) || 1
    const sy = Math.hypot(m[4]!, m[5]!, m[6]!) || 1
    const sz = Math.hypot(m[8]!, m[9]!, m[10]!) || 1
    const m00 = m[0]! / sx
    const m10 = m[1]! / sx
    const m20 = m[2]! / sx
    const m01 = m[4]! / sy
    const m11 = m[5]! / sy
    const m21 = m[6]! / sy
    const m02 = m[8]! / sz
    const m12 = m[9]! / sz
    const m22 = m[10]! / sz

    // Shepperd's method, branch on the largest diagonal term for stability
    const trace = m00 + m11 + m22
    if (trace > 0) {
        const s = 2 * Math.sqrt(trace + 1)
        out[3] = 0.25 * s
        out[0] = (m21 - m12) / s
        out[1] = (m02 - m20) / s
        out[2] = (m10 - m01) / s
    } else if (m00 > m11 && m00 > m22) {
        const s = 2 * Math.sqrt(1 + m00 - m11 - m22)
        out[3] = (m21 - m12) / s
        out[0] = 0.25 * s
        out[1] = (m01 + m10) / s
        out[2] = (m02 + m20) / s
    } else if (m11 > m22) {
        const s = 2 * Math.sqrt(1 + m11 - m00 - m22)
        out[3] = (m02 - m20) / s
        out[0] = (m01 + m10) / s
        out[1] = 0.25 * s
        out[2] = (m12 + m21) / s
    } else {
        const s = 2 * Math.sqrt(1 + m22 - m00 - m11)
        out[3] = (m10 - m01) / s
        out[0] = (m02 + m20) / s
        out[1] = (m12 + m21) / s
        out[2] = 0.25 * s
    }
    return out
}

/**
 * Writes a rigid pose (unit quaternion xyzw + translation) into a
 * column-major mat4 IN PLACE — never reassign Transform.matrix, its position
 * view aliases the buffer. Overwrites all 16 elements (scale becomes 1).
 */
export function quatToMat4(
    q: number[],
    t: { [index: number]: number },
    out: Mat4
): Mat4 {
    const x = q[0]!
    const y = q[1]!
    const z = q[2]!
    const w = q[3]!
    const x2 = x + x
    const y2 = y + y
    const z2 = z + z
    const xx = x * x2
    const xy = x * y2
    const xz = x * z2
    const yy = y * y2
    const yz = y * z2
    const zz = z * z2
    const wx = w * x2
    const wy = w * y2
    const wz = w * z2

    out[0] = 1 - (yy + zz)
    out[1] = xy + wz
    out[2] = xz - wy
    out[3] = 0
    out[4] = xy - wz
    out[5] = 1 - (xx + zz)
    out[6] = yz + wx
    out[7] = 0
    out[8] = xz + wy
    out[9] = yz - wx
    out[10] = 1 - (xx + yy)
    out[11] = 0
    out[12] = t[0]!
    out[13] = t[1]!
    out[14] = t[2]!
    out[15] = 1
    return out
}
