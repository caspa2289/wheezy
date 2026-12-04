import { vec3, vec4, type Mat4, type Vec3 } from 'wgpu-matrix'
import {
    GameObject,
    type IDecal,
    type IGameObject,
    type IMaterial,
    type IMaterialTexture,
    type IScene,
    Mesh,
    renderer,
    Transform,
    writeDecalLocalMatrix,
} from '@wheezy/engine'
import { createSolidTexture, registerGizmoGeometry } from './gizmoGeometry'
import { buildWireframe } from './wireframe'

// amber, so decal boxes read distinctly from the green collider gizmos
const GIZMO_COLOR = [0.95, 0.62, 0.16] as const
const GIZMO_EMISSION = 0.4
/** half extents of 1 — the geometry is built at the decal's real size */
const UNIT_SIZE = vec3.create(2, 2, 2)

interface Segment {
    from: Vec3
    to: Vec3
}

interface GizmoPart {
    marker: IGameObject
    attached: boolean
    /** the box size the marker geometry was built from */
    size: Vec3
}

const sameSize = (a: Vec3, b: Vec3) =>
    a[0] === b[0] && a[1] === b[1] && a[2] === b[2]

/**
 * Wireframe box markers for decals: one per Decal component, sized and
 * oriented exactly like the projected volume, parented to the decal's own node
 * so it rides along with the receiver. Markers are ordinary GameObjects the
 * document serializer skips (they are untracked), and they never cast shadows.
 *
 * Driven by the scene's `gizmoSyncers` hooks, which run before the traversal —
 * attach/detach/re-pose takes effect the same frame.
 */
export class DecalGizmo {
    static #parts = new Map<IDecal, GizmoPart>()
    static #material?: IMaterial
    static #white?: IMaterialTexture

    public static sync(scene: IScene, enabled: boolean) {
        const decals = scene.decals.decals
        this.#releaseDestroyed(scene, decals)

        for (const decal of decals) {
            let part = this.#parts.get(decal)

            if (enabled) {
                // a live size edit changes the wireframe extents — rebuild
                if (part && !sameSize(part.size, decal.size)) {
                    scene.destroyGameObject(part.marker)
                    this.#parts.delete(decal)
                    part = undefined
                }
                const current = part ?? this.#create(scene, decal)
                if (!current.attached) {
                    scene.objectManager.addObject(current.marker, decal.parent)
                    current.attached = true
                }
                this.#pose(current.marker, decal)
                continue
            }

            if (part?.attached) {
                scene.objectManager.destroyObject(part.marker)
                part.attached = false
            }
        }
    }

    /**
     * Drops markers whose decal was destroyed since the last sync — the
     * component is gone from the scene list, so nothing else would ever
     * release its marker.
     */
    static #releaseDestroyed(scene: IScene, decals: readonly IDecal[]) {
        if (this.#parts.size === 0 || this.#parts.size === decals.length) {
            return
        }
        for (const [decal, part] of [...this.#parts]) {
            if (decals.includes(decal)) {
                continue
            }
            if (part.attached) {
                scene.destroyGameObject(part.marker)
            }
            this.#parts.delete(decal)
        }
    }

    static #pose(marker: IGameObject, decal: IDecal) {
        writeDecalLocalMatrix(
            decal.position,
            decal.normal,
            decal.roll,
            UNIT_SIZE,
            marker.transform.matrix as Mat4
        )
    }

    static #create(scene: IScene, decal: IDecal): GizmoPart {
        const geometry = buildBoxWireframe(decal.size)
        const accessors = registerGizmoGeometry(
            scene,
            `wheezy-decal-gizmo-${decal.id}`,
            geometry
        )
        const material = (this.#material ??= this.#createMaterial(
            renderer.device
        ))

        const marker = new GameObject()
        marker.name = `decal gizmo (${decal.parent.name})`
        const transform = new Transform(marker)
        writeDecalLocalMatrix(
            decal.position,
            decal.normal,
            decal.roll,
            UNIT_SIZE,
            transform.matrix as Mat4
        )
        new Mesh(
            marker,
            accessors.positions,
            accessors.indices,
            accessors.normals,
            accessors.uvs,
            accessors.tangents,
            material
        ).castShadow = false

        const part: GizmoPart = {
            marker,
            attached: false,
            size: vec3.clone(decal.size),
        }
        this.#parts.set(decal, part)
        return part
    }

    static #createMaterial(device: GPUDevice): IMaterial {
        const sampler = device.createSampler({
            magFilter: 'nearest',
            minFilter: 'nearest',
        })
        const white = (this.#white ??= {
            view: createSolidTexture(device, [255, 255, 255, 255]),
            sampler,
        })
        return {
            name: 'decal gizmo material',
            baseColorFactor: vec4.create(
                GIZMO_COLOR[0],
                GIZMO_COLOR[1],
                GIZMO_COLOR[2],
                1
            ),
            metallicFactor: 0,
            roughnessFactor: 0.5,
            emissiveFactor: vec3.create(...GIZMO_COLOR),
            baseColorTexture: white,
            metallicRoughnessTexture: white,
            normalTexture: white,
            occlusionTexture: white,
            emissiveTexture: {
                view: createSolidTexture(device, [
                    Math.round(GIZMO_COLOR[0] * GIZMO_EMISSION * 255),
                    Math.round(GIZMO_COLOR[1] * GIZMO_EMISSION * 255),
                    Math.round(GIZMO_COLOR[2] * GIZMO_EMISSION * 255),
                    255,
                ]),
                sampler,
            },
        }
    }
}

/** the 12 edges of the decal's oriented box, at its real extents */
function buildBoxWireframe(size: Vec3) {
    const hx = size[0]! * 0.5
    const hy = size[1]! * 0.5
    const hz = size[2]! * 0.5
    const corners: Array<[number, number, number]> = [
        [-hx, -hy, -hz],
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [-hx, hy, -hz],
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
    ]
    const edges: Array<[number, number]> = [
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
    const segments: Segment[] = edges.map(([a, b]) => ({
        from: vec3.create(...corners[a]!),
        to: vec3.create(...corners[b]!),
    }))
    // the projection axis edge is drawn thicker downstream by sheer size; keep
    // the thickness proportional to the box, clamped like the collider gizmo
    const extent = Math.max(size[0]!, size[1]!, size[2]!)
    const thickness = Math.min(Math.max(extent * 0.02, 0.004), 0.05)
    return buildWireframe(segments, thickness)
}
