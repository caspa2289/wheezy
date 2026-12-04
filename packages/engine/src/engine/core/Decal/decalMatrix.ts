import { vec3, type Mat4, type Vec3 } from 'wgpu-matrix'

const scratchX = vec3.create()
const scratchY = vec3.create()
const scratchZ = vec3.create()
const scratchReference = vec3.create()

/**
 * The decal box's matrix in its parent node's frame:
 * `T(position) × R(normal, roll) × S(size/2)`.
 *
 * The basis is right-handed with +Z along the projection axis (OUT of the
 * receiving surface), +X right and +Y up in the decal plane; `roll` spins X/Y
 * about Z. `DecalSystem.toLocalPlacement` inverts exactly this construction,
 * so a world-space hit round-trips into the same orientation. Passing a size
 * of (2, 2, 2) yields the unscaled basis (unit half extents).
 *
 * Shared by the renderer's DecalUploader and the editor's decal gizmo — the
 * reference-axis choice below must stay in sync with `toLocalPlacement`.
 */
export function writeDecalLocalMatrix(
    position: Vec3,
    normal: Vec3,
    roll: number,
    size: Vec3,
    dst: Mat4
): Mat4 {
    const z = scratchZ
    z[0] = normal[0]!
    z[1] = normal[1]!
    z[2] = normal[2]!
    if (vec3.len(z) > 1e-6) {
        vec3.normalize(z, z)
    } else {
        z[0] = 0
        z[1] = 0
        z[2] = 1
    }
    const reference = scratchReference
    if (Math.abs(z[1]!) > 0.99) {
        reference[0] = 1
        reference[1] = 0
        reference[2] = 0
    } else {
        reference[0] = 0
        reference[1] = 1
        reference[2] = 0
    }
    const x0 = vec3.normalize(vec3.cross(reference, z, scratchX), scratchX)
    const y0 = vec3.cross(z, x0, scratchY)

    const cosine = Math.cos(roll)
    const sine = Math.sin(roll)
    const halfWidth = size[0]! * 0.5
    const halfHeight = size[1]! * 0.5
    const halfDepth = size[2]! * 0.5

    // rolled basis, each axis pre-scaled by its half extent
    for (let i = 0; i < 3; i++) {
        dst[i] = (x0[i]! * cosine + y0[i]! * sine) * halfWidth
        dst[4 + i] = (y0[i]! * cosine - x0[i]! * sine) * halfHeight
        dst[8 + i] = z[i]! * halfDepth
        dst[12 + i] = position[i]!
    }
    dst[3] = 0
    dst[7] = 0
    dst[11] = 0
    dst[15] = 1
    return dst
}
