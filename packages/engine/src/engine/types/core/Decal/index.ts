import { type Vec3, type Vec4 } from 'wgpu-matrix'
import { type IComponent } from '../Component'
import { EntityTypes, type EntityID } from '../Entity'
import { type IGameObject } from '../GameObject'
import { type IMaterialTexture } from '../Mesh'
import { type IRaycastOptions } from '../physics'

/**
 * Which G-buffer channels a decal writes. A channel whose bit is clear
 * contributes alpha 0, so the premultiplied blend leaves that target exactly
 * as the geometry pass wrote it — that is what lets one decal recolor a
 * surface without touching its roughness, and another add only a normal map.
 */
export const DECAL_CHANNELS = {
    baseColor: 1,
    normal: 2,
    orm: 4,
    emission: 8,
} as const

export type TDecalChannelMask = number

/** an image source `DecalSystem.createMaterial` can upload */
export type TDecalImageSource = ImageBitmap | ImageData | Blob | string

export interface IDecalMaterialInit {
    /** base color (RGBA) — its alpha is the decal's mask */
    baseColor?: TDecalImageSource
    /** tangent-space normal map, sampled as `rgb * 2 - 1` */
    normal?: TDecalImageSource
    /**
     * metallic-roughness-occlusion map in the glTF channel order the G-buffer
     * uses: occlusion in .r, roughness in .g, metallic in .b
     */
    metallicRoughness?: TDecalImageSource
    emission?: TDecalImageSource

    baseColorFactor?: Vec4
    emissiveFactor?: Vec3
    metallic?: number
    roughness?: number
    occlusion?: number
    /** scales the normal map's xy before it is blended into the surface frame */
    normalScale?: number
    /**
     * write the metallic/roughness/occlusion channel from the factors alone
     * (no `metallicRoughness` texture). Off by default so a plain color decal
     * does not flatten the receiver's material response.
     */
    affectsOrm?: boolean
    /** overrides the derived channel mask */
    channels?: TDecalChannelMask
}

/**
 * A GPU-ready decal material. Built by `DecalSystem.createMaterial`, which
 * fills every texture slot (absent channels get a neutral 1×1 default and are
 * skipped by the channel mask, so they cost nothing but a binding).
 */
export interface IDecalMaterial {
    name?: string
    baseColorTexture: IMaterialTexture
    normalTexture: IMaterialTexture
    metallicRoughnessTexture: IMaterialTexture
    emissionTexture: IMaterialTexture
    baseColorFactor: Vec4
    emissiveFactor: Vec3
    metallic: number
    roughness: number
    occlusion: number
    normalScale: number
    channels: TDecalChannelMask
}

export interface IDecalProps {
    material: IDecalMaterial
    /** box centre in the parent node's frame */
    position?: Vec3
    /**
     * projection axis in the parent node's frame — the direction OUT of the
     * receiving surface (a raycast hit normal). The decal paints the surfaces
     * it faces, so this is the surface normal, not the ray direction.
     */
    normal?: Vec3
    /** rotation about `normal`, radians */
    roll?: number
    /** full box extents: width (x), height (y), projection depth (z) */
    size?: Vec3
    /** 0–1 multiplier over the material's own alpha */
    opacity?: number
    /** seconds until the decal fades out completely; undefined = permanent */
    lifetime?: number
    /** seconds over which the decal fades before expiring */
    fadeTime?: number
    /** drawn after lower priorities, so higher values paint on top */
    priority?: number
    /**
     * surfaces turned away from `normal` by more than this many degrees stop
     * receiving the decal — what keeps a box from painting the wall behind it
     */
    angleFade?: number
}

export interface IDecalSpawnOptions extends Omit<
    IDecalProps,
    'position' | 'normal'
> {
    /** ray length; defaults to 100 */
    maxDistance?: number
    layers?: IRaycastOptions['layers']
    solid?: boolean
    /** world-space roll reference — the spawned decal's up points at it */
    up?: Vec3
}

export interface IDecal extends IComponent<EntityTypes.decal> {
    material: IDecalMaterial
    /** box centre in the parent node's frame */
    readonly position: Vec3
    /** projection axis (out of the receiving surface) in the parent frame */
    readonly normal: Vec3
    /** rotation about `normal`, radians */
    roll: number
    /** full box extents in the parent frame */
    readonly size: Vec3
    opacity: number
    /** seconds until expiry; undefined = permanent */
    lifetime?: number
    readonly fadeTime: number
    priority: number
    /** degrees; see IDecalProps.angleFade */
    angleFade: number
    /** seconds left before expiry; Infinity for a permanent decal */
    remaining: number
    /** false once the fade finished — the uploader skips it and drops its slot */
    readonly alive: boolean
    /** current lifetime fade multiplier in [0, 1] — 1 until `fadeTime` remains */
    readonly fade: number
    /**
     * world-space box matrix (centre + basis + half extents), refreshed by the
     * renderer every frame before culling — read by gizmos and debug tooling
     */
    readonly worldMatrix: Float32Array
    /** repositions/reorients the decal from a world-space point and normal */
    placeFromWorld: (worldPosition: Vec3, worldNormal: Vec3, up?: Vec3) => void
}

export interface IDecalSystem {
    /** live decals, in registration order */
    readonly decals: readonly IDecal[]
    /**
     * When false, `update` does not advance lifetimes. The editor turns this
     * off (like `physics.enabled` / `animations.enabled` / `scripts.enabled`)
     * so authored decals carrying a lifetime do not expire while being edited
     * — expiry is a play-mode/runtime concern.
     */
    enabled: boolean
    /** GPU instance capacity; extras are rejected (or evict the oldest) */
    maxDecals: number
    /** when true, registering past `maxDecals` drops the oldest decal instead */
    evictOldest: boolean

    registerDecal: (decal: IDecal) => void
    unregisterDecal: (decal: IDecal) => void
    /** every decal attached to one GameObject */
    forGameObject: (gameObject: IGameObject) => IDecal[]
    /**
     * Converts a world-space placement (a raycast hit, typically) into the
     * receiver node's local frame, deriving the roll that keeps the decal
     * upright with respect to `up`. Used by `spawnAt` and
     * `Decal.placeFromWorld`.
     */
    toLocalPlacement: (
        gameObject: IGameObject,
        worldPosition: Vec3,
        worldNormal: Vec3,
        up?: Vec3
    ) => { position: Vec3; normal: Vec3; roll: number }
    /** uploads the given images into a GPU decal material */
    createMaterial: (init: IDecalMaterialInit) => Promise<IDecalMaterial>
    /** destroys every GPU texture this system uploaded */
    destroyMaterial: (material: IDecalMaterial) => void
    /**
     * raycasts and attaches a decal to the hit GameObject — the hit point and
     * normal are converted into the receiver's node frame, so the decal rides
     * along when the object moves. Returns undefined when nothing was hit.
     */
    spawnAt: (
        origin: Vec3,
        direction: Vec3,
        options: IDecalSpawnOptions
    ) => IDecal | undefined
    /** advances lifetimes/fades; called by the engine once per frame */
    update: (dtSeconds: number) => void
    dispose: () => void
}

export type TDecalId = EntityID
