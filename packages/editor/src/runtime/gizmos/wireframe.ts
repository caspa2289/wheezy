import { vec3, type Vec3 } from 'wgpu-matrix'

/**
 * Wireframe geometry builder shared by the editor gizmos: every edge is one
 * thin oriented cuboid (the SelectionBox recipe — no line primitive exists in
 * the engine's pipeline, and thin boxes shade correctly from any angle).
 * Output matches the geometry pipeline's hardcoded vertex layout (float32x3
 * position/normal/tangent, float32x2 uv, uint16 indices, CCW winding seen
 * from outside).
 */

export interface WireframeGeometry {
    positions: Float32Array
    normals: Float32Array
    tangents: Float32Array
    uvs: Float32Array
    indices: Uint16Array
    vertexCount: number
}

interface Segment {
    from: Vec3
    to: Vec3
}

/** appends one thin cuboid along the segment to the accumulator arrays */
function emitSegment(
    segment: Segment,
    thickness: number,
    positions: number[],
    normals: number[],
    tangents: number[],
    uvs: number[],
    indices: number[]
) {
    const half = thickness / 2
    const axis = vec3.sub(segment.to, segment.from, vec3.create())
    const length = vec3.len(axis)
    if (length < 1e-9) {
        return
    }
    vec3.scale(axis, 1 / length, axis)
    // orthonormal frame around the segment axis
    const helper =
        Math.abs(axis[1]!) < 0.9 ? vec3.create(0, 1, 0) : vec3.create(1, 0, 0)
    const u = vec3.normalize(vec3.cross(helper, axis, vec3.create()))
    const v = vec3.cross(axis, u, vec3.create())
    // half-extent vectors of the oriented box — (axis, u, v) is right-handed
    // by construction (v = axis × u), so the face windings below are
    // consistently outward
    const hx = vec3.scale(axis, length / 2, vec3.create())
    const hy = vec3.scale(u, half, vec3.create())
    const hz = vec3.scale(v, half, vec3.create())
    const center = vec3.addScaled(segment.from, axis, length / 2, vec3.create())
    const n = (vec: Vec3): Vec3 => vec3.normalize(vec, vec3.create())
    const nx = n(hx)
    const ny = n(hy)
    const nz = n(hz)
    const corner = (sx: number, sy: number, sz: number): Vec3 =>
        vec3.create(
            center[0]! + sx * hx[0]! + sy * hy[0]! + sz * hz[0]!,
            center[1]! + sx * hx[1]! + sy * hy[1]! + sz * hz[1]!,
            center[2]! + sx * hx[2]! + sy * hy[2]! + sz * hz[2]!
        )
    type Face = { corners: Vec3[]; normal: Vec3; tangent: Vec3 }
    const faces: Face[] = [
        {
            corners: [
                corner(1, -1, 1),
                corner(1, -1, -1),
                corner(1, 1, -1),
                corner(1, 1, 1),
            ],
            normal: nx,
            tangent: ny,
        },
        {
            corners: [
                corner(-1, -1, -1),
                corner(-1, -1, 1),
                corner(-1, 1, 1),
                corner(-1, 1, -1),
            ],
            normal: vec3.scale(nx, -1, vec3.create()),
            tangent: ny,
        },
        {
            corners: [
                corner(-1, 1, 1),
                corner(1, 1, 1),
                corner(1, 1, -1),
                corner(-1, 1, -1),
            ],
            normal: ny,
            tangent: nx,
        },
        {
            corners: [
                corner(-1, -1, -1),
                corner(1, -1, -1),
                corner(1, -1, 1),
                corner(-1, -1, 1),
            ],
            normal: vec3.scale(ny, -1, vec3.create()),
            tangent: nx,
        },
        {
            corners: [
                corner(-1, -1, 1),
                corner(1, -1, 1),
                corner(1, 1, 1),
                corner(-1, 1, 1),
            ],
            normal: nz,
            tangent: nx,
        },
        {
            corners: [
                corner(1, -1, -1),
                corner(-1, -1, -1),
                corner(-1, 1, -1),
                corner(1, 1, -1),
            ],
            normal: vec3.scale(nz, -1, vec3.create()),
            tangent: nx,
        },
    ]
    const faceUvs: Array<[number, number]> = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
    ]
    for (const face of faces) {
        const first = positions.length / 3
        for (let i = 0; i < 4; i++) {
            positions.push(...face.corners[i]!)
            normals.push(...face.normal)
            tangents.push(...face.tangent)
            uvs.push(...faceUvs[i]!)
        }
        indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
    }
}

/**
 * Builds renderable wireframe geometry from a segment list. `thickness` is
 * the full edge width in the geometry's local units.
 */
export function buildWireframe(
    segments: Segment[],
    thickness: number
): WireframeGeometry {
    const positions: number[] = []
    const normals: number[] = []
    const tangents: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    for (const segment of segments) {
        emitSegment(
            segment,
            thickness,
            positions,
            normals,
            tangents,
            uvs,
            indices
        )
    }
    return {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        tangents: new Float32Array(tangents),
        uvs: new Float32Array(uvs),
        indices: new Uint16Array(indices),
        vertexCount: positions.length / 3,
    }
}
