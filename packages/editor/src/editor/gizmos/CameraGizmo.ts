import {
    type GLTFAccessor,
    type IMaterial,
    type IMesh,
    type IScene,
    GameObject,
    type PerspectiveCamera,
    Mesh,
    renderer,
    Transform,
} from '@wheezy/engine'
import { vec3, vec4, type Vec3 } from 'wgpu-matrix'
import { buildWireframe } from '../../runtime/gizmos/wireframe'

/**
 * Purple wireframe marker (body cube + view frustum) for the document's
 * camera nodes, drawn in the camera's LOCAL space as a child of the camera
 * GameObject so it follows position and rotation for free. Editor-only
 * (the demos have no camera gizmos); visibility is the EditorScene's
 * `showCameraGizmos` View-menu toggle, and picking goes through the node's
 * GIZMO-layer proxy (PickProxies), not this mesh.
 *
 * The frustum shape follows the camera's real fov/aspectRatio at display
 * distances (not the real near/far planes — those are usually huge); the
 * geometry rebuilds when either value changes.
 */

const CAMERA_GIZMO_COLOR = vec3.create(0.65, 0.25, 0.95)
const CAMERA_GIZMO_EMISSION = 0.5
const BODY_SIZE = 0.12
const FRUSTUM_NEAR = 0.2
const FRUSTUM_FAR = 0.62
const EDGE_THICKNESS = 0.014

interface CameraGizmoParts {
    marker: GameObject
    mesh?: IMesh
    attached: boolean
    fov: number
    aspect: number
}

export class CameraGizmo {
    static #parts = new WeakMap<PerspectiveCamera, CameraGizmoParts>()
    static #material?: IMaterial
    static #white?: { view: GPUTextureView; sampler: GPUSampler }
    static #textures: GPUTexture[] = []

    public static sync(
        scene: IScene,
        enabled: boolean,
        cameras: readonly PerspectiveCamera[]
    ) {
        for (const camera of cameras) {
            const parts = this.#parts.get(camera)

            if (enabled) {
                const live = parts ?? this.#create(scene, camera)
                this.#parts.set(camera, live)
                // rebuild when the frustum shape no longer matches the camera
                if (
                    live.mesh &&
                    (Math.abs(live.fov - camera.fov) > 1e-3 ||
                        Math.abs(live.aspect - camera.aspectRatio) > 1e-4)
                ) {
                    this.#rebuildMesh(scene, camera, live)
                }
                if (!live.attached) {
                    scene.objectManager.addObject(live.marker, camera)
                    live.attached = true
                }
            } else if (parts?.attached) {
                // tree-only removal: the Mesh and its GPU buffers survive, so
                // re-enabling re-uploads nothing
                scene.objectManager.destroyObject(parts.marker)
                parts.attached = false
            }
        }
    }

    static #create(scene: IScene, camera: PerspectiveCamera): CameraGizmoParts {
        const marker = new GameObject()
        marker.name = `camera gizmo (${camera.name})`
        new Transform(marker)
        const parts: CameraGizmoParts = {
            marker,
            attached: false,
            fov: camera.fov,
            aspect: camera.aspectRatio,
        }
        this.#buildMesh(scene, camera, parts)
        return parts
    }

    static #rebuildMesh(
        scene: IScene,
        camera: PerspectiveCamera,
        parts: CameraGizmoParts
    ) {
        if (parts.mesh) {
            renderer.releaseMesh(parts.mesh, scene)
            parts.mesh.destroy()
            parts.mesh = undefined
        }
        parts.fov = camera.fov
        parts.aspect = camera.aspectRatio
        this.#buildMesh(scene, camera, parts)
    }

    static #buildMesh(
        scene: IScene,
        camera: PerspectiveCamera,
        parts: CameraGizmoParts
    ) {
        const geometry = buildWireframe(
            buildCameraSegments(camera.fov, camera.aspectRatio),
            EDGE_THICKNESS
        )
        const register = (
            attribute: string,
            data: Float32Array | Uint16Array,
            byteStride: number,
            elementType: GLTFAccessor['elementType'],
            componentType: number,
            count: number,
            usage: GPUBufferUsageFlags
        ): GLTFAccessor => {
            const id = `wheezy-editor-camera-gizmo-${camera.id}-${attribute}`
            scene.bufferStorage.buffers.set(id, data.buffer as ArrayBuffer)
            return {
                byteStride,
                count,
                componentType,
                elementType,
                byteOffset: 0,
                byteLength: data.byteLength,
                bufferId: id,
                usage,
            }
        }
        parts.mesh = new Mesh(
            parts.marker,
            register(
                'positions',
                geometry.positions,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            register(
                'indices',
                geometry.indices,
                2,
                'uint16',
                5123,
                geometry.indices.length,
                GPUBufferUsage.INDEX
            ),
            register(
                'normals',
                geometry.normals,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            register(
                'uvs',
                geometry.uvs,
                8,
                'float32x2',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            register(
                'tangents',
                geometry.tangents,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            (this.#material ??= this.#createMaterial())
        )
        parts.mesh.castShadow = false
    }

    static #createMaterial(): IMaterial {
        const device = renderer.device
        const solid = (rgba: number[]) => {
            const texture = device.createTexture({
                label: 'camera gizmo texture',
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
            this.#textures.push(texture)
            return texture.createView()
        }
        const white = (this.#white ??= {
            view: solid([255, 255, 255, 255]),
            sampler: device.createSampler({
                magFilter: 'nearest',
                minFilter: 'nearest',
            }),
        })
        const emissive = solid([
            Math.round(CAMERA_GIZMO_COLOR[0]! * CAMERA_GIZMO_EMISSION * 255),
            Math.round(CAMERA_GIZMO_COLOR[1]! * CAMERA_GIZMO_EMISSION * 255),
            Math.round(CAMERA_GIZMO_COLOR[2]! * CAMERA_GIZMO_EMISSION * 255),
            255,
        ])
        return {
            name: 'camera gizmo material',
            baseColorFactor: vec4.create(
                CAMERA_GIZMO_COLOR[0]!,
                CAMERA_GIZMO_COLOR[1]!,
                CAMERA_GIZMO_COLOR[2]!,
                1
            ),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.clone(CAMERA_GIZMO_COLOR),
            baseColorTexture: white,
            metallicRoughnessTexture: white,
            normalTexture: white,
            occlusionTexture: white,
            emissiveTexture: { view: emissive, sampler: white.sampler },
        }
    }
}

/**
 * The marker's segments in camera LOCAL space (the camera looks down −Z):
 * a body cube at the origin plus the near rect, far rect and the four
 * connecting edges of a display-scale frustum.
 */
function buildCameraSegments(
    fovDegrees: number,
    aspect: number
): Array<{ from: Vec3; to: Vec3 }> {
    const segments: Array<{ from: Vec3; to: Vec3 }> = []
    const v = (x: number, y: number, z: number): Vec3 => vec3.create(x, y, z)

    // body cube
    const h = BODY_SIZE / 2
    const cubeCorners = [
        v(-h, -h, -h),
        v(h, -h, -h),
        v(h, h, -h),
        v(-h, h, -h),
        v(-h, -h, h),
        v(h, -h, h),
        v(h, h, h),
        v(-h, h, h),
    ]
    const cubeEdges: Array<[number, number]> = [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 0],
        [4, 5],
        [5, 6],
        [6, 7],
        [7, 4],
        [0, 4],
        [1, 5],
        [2, 6],
        [3, 7],
    ]
    for (const [a, b] of cubeEdges) {
        segments.push({ from: cubeCorners[a]!, to: cubeCorners[b]! })
    }

    // frustum (looking down −Z)
    const halfHeight = (d: number) =>
        d * Math.tan(((fovDegrees / 2) * Math.PI) / 180)
    const rect = (d: number): Vec3[] => {
        const hh = halfHeight(d)
        const hw = hh * (aspect || 1)
        return [v(-hw, -hh, -d), v(hw, -hh, -d), v(hw, hh, -d), v(-hw, hh, -d)]
    }
    const near = rect(FRUSTUM_NEAR)
    const far = rect(FRUSTUM_FAR)
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4
        segments.push({ from: near[i]!, to: near[j]! })
        segments.push({ from: far[i]!, to: far[j]! })
        segments.push({ from: near[i]!, to: far[i]! })
    }
    return segments
}
