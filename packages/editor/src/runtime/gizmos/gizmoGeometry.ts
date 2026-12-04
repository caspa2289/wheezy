import { type GLTFAccessor, type IScene } from '@wheezy/engine'
import { type WireframeGeometry } from './wireframe'

export interface MeshAccessors {
    positions: GLTFAccessor
    indices: GLTFAccessor
    normals: GLTFAccessor
    uvs: GLTFAccessor
    tangents: GLTFAccessor
}

/**
 * Registers generated gizmo geometry into the scene's buffer storage and
 * returns the accessors a `Mesh` component needs. Shared by every editor gizmo
 * that builds its own wireframe (colliders, decals) — the engine has no
 * line primitive, so gizmos are thin oriented cuboids shaded like any mesh.
 *
 * `bufferPrefix` must be unique per gizmo instance; entries are always
 * overwritten so a rebuild (a live dimension edit) reuses the same ids and
 * still uploads the NEW geometry.
 */
export function registerGizmoGeometry(
    scene: IScene,
    bufferPrefix: string,
    mesh: WireframeGeometry
): MeshAccessors {
    const register = (
        attribute: string,
        data: Float32Array | Uint16Array,
        byteStride: number,
        elementType: GLTFAccessor['elementType'],
        componentType: number,
        count: number,
        usage: GPUBufferUsageFlags
    ): GLTFAccessor => {
        const bufferId = `${bufferPrefix}-${attribute}`
        scene.bufferStorage.buffers.set(bufferId, data.buffer as ArrayBuffer)
        return {
            byteStride,
            count,
            componentType,
            elementType,
            byteOffset: 0,
            byteLength: data.byteLength,
            bufferId,
            usage,
        }
    }

    return {
        positions: register(
            'positions',
            mesh.positions,
            12,
            'float32x3',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        normals: register(
            'normals',
            mesh.normals,
            12,
            'float32x3',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        tangents: register(
            'tangents',
            mesh.tangents,
            12,
            'float32x3',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        uvs: register(
            'uvs',
            mesh.uvs,
            8,
            'float32x2',
            5126,
            mesh.vertexCount,
            GPUBufferUsage.VERTEX
        ),
        indices: register(
            'indices',
            mesh.indices,
            2,
            'uint16',
            5123,
            mesh.indices.length,
            GPUBufferUsage.INDEX
        ),
    }
}

/** a 1×1 solid-color texture — gizmo materials need no real maps */
export function createSolidTexture(
    device: GPUDevice,
    rgba: number[]
): GPUTextureView {
    const texture = device.createTexture({
        label: 'gizmo texture',
        size: [1, 1, 1],
        format: 'rgba8unorm',
        usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT,
    })
    device.queue.writeTexture(
        { texture },
        new Uint8Array(rgba),
        { bytesPerRow: 4 },
        [1, 1, 1]
    )
    return texture.createView()
}
