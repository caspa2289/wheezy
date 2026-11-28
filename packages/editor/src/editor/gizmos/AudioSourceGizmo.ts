import {
    EntityTypes,
    GameObject,
    type GLTFAccessor,
    type IAudioSource,
    type IMaterial,
    type IScene,
    Mesh,
    renderer,
    Transform,
} from '@wheezy/engine'
import { vec3, vec4, type Vec3 } from 'wgpu-matrix'
import { buildWireframe } from '../../runtime/gizmos/wireframe'

const COLOR = vec3.create(0.1, 0.8, 0.95)
const EMISSION = 0.55
const EDGE_THICKNESS = 0.014
const SOURCE_SPACING = 0.32

interface GizmoParts {
    marker: GameObject
    attached: boolean
}

interface GizmoAccessors {
    positions: GLTFAccessor
    indices: GLTFAccessor
    normals: GLTFAccessor
    uvs: GLTFAccessor
    tangents: GLTFAccessor
}

export class AudioSourceGizmo {
    static #parts = new WeakMap<IScene, Map<IAudioSource, GizmoParts>>()
    static #geometry = new WeakMap<IScene, GizmoAccessors>()
    static #material?: IMaterial
    static #textures: GPUTexture[] = []

    static sync(scene: IScene, enabled: boolean) {
        let parts = this.#parts.get(scene)
        if (!parts) {
            parts = new Map()
            this.#parts.set(scene, parts)
        }

        for (const source of scene.audio.sources) {
            let gizmo = parts.get(source)
            if (enabled) {
                if (!gizmo) {
                    gizmo = this.#create(scene, source)
                    parts.set(source, gizmo)
                }
                if (!gizmo.attached) {
                    scene.objectManager.addObject(gizmo.marker, source.parent)
                    gizmo.attached = true
                }
                const siblings = source.parent.getComponents(
                    EntityTypes.audioSource
                )
                gizmo.marker.transform.position[0] =
                    Math.max(0, siblings.indexOf(source)) * SOURCE_SPACING
            } else if (gizmo?.attached) {
                scene.objectManager.destroyObject(gizmo.marker)
                gizmo.attached = false
            }
        }

        for (const [source] of parts) {
            if (!scene.audio.sources.includes(source)) {
                this.releaseSource(scene, source)
            }
        }
    }

    static releaseSource(scene: IScene, source: IAudioSource) {
        const parts = this.#parts.get(scene)
        const gizmo = parts?.get(source)
        if (!parts || !gizmo) {
            return
        }
        parts.delete(source)
        if (scene.objectManager.getObjectPath(gizmo.marker)) {
            scene.objectManager.destroyObject(gizmo.marker)
        }
        const mesh = gizmo.marker.getComponent(EntityTypes.mesh)
        if (mesh) {
            renderer.releaseMesh(mesh, scene)
            mesh.destroy()
        }
        gizmo.marker.getComponent(EntityTypes.transform)?.destroy()
    }

    static #create(scene: IScene, source: IAudioSource): GizmoParts {
        const marker = new GameObject()
        marker.name = `audio source gizmo (${source.parent.name})`
        new Transform(marker)
        const geometry = this.#ensureGeometry(scene)
        const mesh = new Mesh(
            marker,
            geometry.positions,
            geometry.indices,
            geometry.normals,
            geometry.uvs,
            geometry.tangents,
            (this.#material ??= this.#createMaterial())
        )
        mesh.castShadow = false
        return { marker, attached: false }
    }

    static #ensureGeometry(scene: IScene): GizmoAccessors {
        const cached = this.#geometry.get(scene)
        if (cached) {
            return cached
        }
        const geometry = buildWireframe(buildSpeakerSegments(), EDGE_THICKNESS)
        const register = (
            attribute: string,
            data: Float32Array | Uint16Array,
            byteStride: number,
            elementType: GLTFAccessor['elementType'],
            componentType: number,
            count: number,
            usage: GPUBufferUsageFlags
        ): GLTFAccessor => {
            const id = `wheezy-audio-source-gizmo-${attribute}`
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
        const accessors = {
            positions: register(
                'positions',
                geometry.positions,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            indices: register(
                'indices',
                geometry.indices,
                2,
                'uint16',
                5123,
                geometry.indices.length,
                GPUBufferUsage.INDEX
            ),
            normals: register(
                'normals',
                geometry.normals,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            uvs: register(
                'uvs',
                geometry.uvs,
                8,
                'float32x2',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
            tangents: register(
                'tangents',
                geometry.tangents,
                12,
                'float32x3',
                5126,
                geometry.vertexCount,
                GPUBufferUsage.VERTEX
            ),
        }
        this.#geometry.set(scene, accessors)
        return accessors
    }

    static #createMaterial(): IMaterial {
        const device = renderer.device
        const solid = (rgba: number[]) => {
            const texture = device.createTexture({
                label: 'audio source gizmo texture',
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
        const white = {
            view: solid([255, 255, 255, 255]),
            sampler: device.createSampler({
                magFilter: 'nearest',
                minFilter: 'nearest',
            }),
        }
        const emissive = solid([
            Math.round(COLOR[0]! * EMISSION * 255),
            Math.round(COLOR[1]! * EMISSION * 255),
            Math.round(COLOR[2]! * EMISSION * 255),
            255,
        ])
        return {
            name: 'audio source gizmo material',
            baseColorFactor: vec4.create(COLOR[0]!, COLOR[1]!, COLOR[2]!, 1),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.clone(COLOR),
            baseColorTexture: white,
            metallicRoughnessTexture: white,
            normalTexture: white,
            occlusionTexture: white,
            emissiveTexture: { view: emissive, sampler: white.sampler },
        }
    }
}

function buildSpeakerSegments(): Array<{ from: Vec3; to: Vec3 }> {
    const segments: Array<{ from: Vec3; to: Vec3 }> = []
    const v = (x: number, y: number, z: number) => vec3.create(x, y, z)
    const rectangle = (halfX: number, halfY: number, z: number) => [
        v(-halfX, -halfY, z),
        v(halfX, -halfY, z),
        v(halfX, halfY, z),
        v(-halfX, halfY, z),
    ]
    const connectRectangle = (points: Vec3[]) => {
        for (let i = 0; i < points.length; i++) {
            segments.push({
                from: points[i]!,
                to: points[(i + 1) % points.length]!,
            })
        }
    }

    const bodyBack = rectangle(0.1, 0.13, 0.12)
    const bodyFront = rectangle(0.1, 0.13, -0.04)
    const mouth = rectangle(0.22, 0.22, -0.34)
    connectRectangle(bodyBack)
    connectRectangle(bodyFront)
    connectRectangle(mouth)
    for (let i = 0; i < 4; i++) {
        segments.push(
            { from: bodyBack[i]!, to: bodyFront[i]! },
            { from: bodyFront[i]!, to: mouth[i]! }
        )
    }
    return segments
}
