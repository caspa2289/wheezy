/**
 * Deferred decals — projected material patches blended into the G-buffer of
 * whatever surface their box overlaps (bullet holes, scorch marks, blood,
 * paint, projected logos).
 *
 * A decal is an ordinary {@link IDecal} component, so **any GameObject can
 * carry any number of them**, and each one inherits its parent's world
 * transform: a decal on a moving, simulated or animated object rides along
 * with no CPU reprojection. Position, projection axis and size are LOCAL to
 * the parent node (the `Collider.offset` convention).
 *
 * Because decals rewrite albedo/normal/metallic-roughness/emission *before*
 * the lighting pass, they receive lighting, shadows, IBL, exposure, FXAA and
 * the `OUT_*` debug views for free.
 *
 * @example Runtime bullet holes
 * ```ts
 * import { Decal, scene, vec3 } from '@wheezy/engine'
 *
 * // build materials once — createMaterial is async and uploads GPU textures
 * const hole = await scene.decals.createMaterial({
 *     baseColor: 'assets/hole.png',      // URL | Blob | ImageBitmap | ImageData
 *     normal: 'assets/hole-n.png',
 *     normalScale: 1.5,
 *     roughness: 0.95,
 *     affectsOrm: true,                  // write roughness from the factor too
 * })
 *
 * // raycast + attach in one call; parents to whatever was hit
 * scene.decals.spawnAt(camera.worldPosition, camera.forward, {
 *     material: hole,
 *     size: vec3.create(0.25, 0.25, 0.2),
 *     lifetime: 10,
 * })
 *
 * // or place explicitly — as many per GameObject as you like
 * new Decal(gameObject, scene.decals, {
 *     material: hole,
 *     position: vec3.create(0.1, 0, 0.5),   // local to the node
 *     normal: vec3.create(0, 0, 1),         // local, OUT of the surface
 *     size: vec3.create(0.3, 0.3, 0.6),
 * })
 * ```
 *
 * ## Constraints worth knowing before you ship
 * - **Deferred pipeline only.** The `decal` stage lives between `geometry` and
 *   `lighting`, so a pipeline built by `createAlbedoPipeline` shows no decals.
 *   `initEngine` defaults to `createDeferredPipeline`, so runtime games and
 *   exports work out of the box; the *editor* boots in albedo/unlit and needs
 *   its pipeline toggle switched to full lighting.
 * - **`spawnAt` needs a collider** on the target — it raycasts the physics
 *   world. Without one, place the decal yourself via `new Decal(...)` or
 *   `toLocalPlacement`.
 * - **Non-uniform parent scale stretches the decal** (size is local). Divide
 *   the desired world size by the node's per-axis scale to compensate.
 * - **Skinned receivers:** parent the decal to a *joint* GameObject to ride the
 *   animation. Parented to the skinned mesh's node it follows the node only,
 *   and the surface slides underneath it.
 * - **A decal's normal map replaces the receiver's normal detail** inside its
 *   area — the decal pass samples depth but cannot read the G-buffer it writes,
 *   so it blends against a depth-derived geometric normal.
 * - Textures are uploaded with a **single mip level**, so decals seen at
 *   grazing angles or far away can alias.
 *
 * @see IDecalSystem for the scene-level API (`scene.decals`)
 * @see DECAL_CHANNELS for the per-channel write mask
 */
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

/**
 * Bitmask of {@link DECAL_CHANNELS} selecting which G-buffer targets a decal
 * writes. Derived by `createMaterial` from which maps and factors you supply;
 * pass `IDecalMaterialInit.channels` to override it.
 */
export type TDecalChannelMask = number

/**
 * An image `DecalSystem.createMaterial` can upload. A `string` is a URL that
 * gets `fetch`ed; everything else is uploaded as-is. All of them end up as a
 * single-mip-level `rgba8unorm` texture with a shared clamp-to-edge sampler —
 * decals must not tile out of their box.
 */
export type TDecalImageSource = ImageBitmap | ImageData | Blob | string

/**
 * Authoring input for {@link IDecalSystem.createMaterial}. Every field is
 * optional: a channel you omit is left alone on the receiver rather than
 * overwritten with a default, which is what keeps a plain color splat from
 * flattening a polished surface's roughness and metallic.
 */
export interface IDecalMaterialInit {
    /**
     * Base color (RGBA) — its **alpha is the decal's mask**, multiplied by
     * `Decal.opacity`, the angle fade and the soft box border. A map with no
     * alpha gradient gives a hard-edged patch.
     */
    baseColor?: TDecalImageSource
    /**
     * Tangent-space normal map, sampled as `rgb * 2 - 1` and re-based onto the
     * receiver's surface frame (built from a depth-derived geometric normal and
     * the decal's right axis), so the detail wraps curved surfaces instead of
     * staying flat on the projection plane. Note it *replaces* the receiver's
     * own normal detail inside the decal area.
     */
    normal?: TDecalImageSource
    /**
     * metallic-roughness-occlusion map in the glTF channel order the G-buffer
     * uses: occlusion in .r, roughness in .g, metallic in .b
     */
    metallicRoughness?: TDecalImageSource
    /**
     * Emissive map. Blends **additively** into the G-buffer's emission target
     * (not premultiplied), scaled by `emissiveFactor` — so a decal can glow
     * without covering what already emits there.
     */
    emission?: TDecalImageSource

    /** multiplied into the base color sample; defaults to opaque white */
    baseColorFactor?: Vec4
    /** multiplied into the emission sample; defaults to black (no emission) */
    emissiveFactor?: Vec3
    /** 0–1, default 0 — only written when the ORM channel is active */
    metallic?: number
    /** 0–1, default 1 — only written when the ORM channel is active */
    roughness?: number
    /** 0–1, default 1 — only written when the ORM channel is active */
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
    /**
     * Which targets this material writes. The renderer caches one bind group
     * per material object, so **share one material between decals** that look
     * the same — a hundred bullet holes should not mean a hundred uploads.
     */
    channels: TDecalChannelMask
}

/**
 * Construction options for the {@link IDecal} component. Only `material` is
 * required; the defaults describe a 1×1×1 box at the node origin projecting
 * along its local +Z, permanently.
 *
 * `position`, `normal` and `size` are in the **parent node's frame** and are
 * therefore scaled by it — on a node scaled (16, 0.2, 16), a `size` of
 * `[0.09, 2.5, 0.09]` is a 1.4-unit square patch on the ground. Divide the
 * world size you want by the node's per-axis scale.
 *
 * Note the editor's scene document authors `roll` and `angleFade` in DEGREES
 * and converts on apply; this API takes radians for `roll`.
 */
export interface IDecalProps {
    /** from `scene.decals.createMaterial(...)`; safe to share between decals */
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
    /**
     * seconds until the decal fades out completely and destroys itself;
     * undefined = permanent. Only advances while
     * {@link IDecalSystem.enabled} is true, so editor-authored decals never
     * expire while you edit them.
     */
    lifetime?: number
    /** seconds over which the decal fades before expiring; default 0.5 */
    fadeTime?: number
    /** drawn after lower priorities, so higher values paint on top */
    priority?: number
    /**
     * surfaces turned away from `normal` by more than this many degrees stop
     * receiving the decal — what keeps a box from painting the wall behind it
     */
    angleFade?: number
}

/**
 * Options for {@link IDecalSystem.spawnAt}: everything a decal takes except
 * `position` and `normal`, which come from the raycast hit, plus the ray
 * itself.
 *
 * **The target needs a collider** — this raycasts the physics world, so a
 * purely visual mesh is not hittable. Placement precision equals collider
 * precision: a trimesh/box gives the true surface, a sphere or capsule gives
 * its analytic surface, and an object with no collider at all is simply
 * unhittable (place those decals yourself with `new Decal(...)`).
 */
export interface IDecalSpawnOptions extends Omit<
    IDecalProps,
    'position' | 'normal'
> {
    /** ray length; defaults to 100 */
    maxDistance?: number
    /** collision-layer mask for the ray; defaults to the physics system's */
    layers?: IRaycastOptions['layers']
    /** hit the inside faces of solid colliders too */
    solid?: boolean
    /**
     * World-space reference the decal is rolled to be upright against — pass
     * the camera's up (or forward) so a floor decal reads correctly from the
     * viewer. Defaults to world +Y, falling back to the engine's forward (-Z)
     * when that is degenerate, i.e. when painting a horizontal surface.
     */
    up?: Vec3
}

/**
 * A decal component: one projected material patch attached to a GameObject.
 * Any number of them may share one node, and each keeps its own placement, so
 * repeated impacts accumulate instead of overwriting.
 *
 * Construct it directly (`new Decal(gameObject, scene.decals, props)`) or via
 * {@link IDecalSystem.spawnAt}. Destruction is automatic — `destroy()` (and
 * therefore destroying the GameObject, or the whole scene) unregisters it and
 * frees its GPU instance slot.
 *
 * Mutating `position`, `normal`, `size` or `roll` takes effect on the next
 * rendered frame: the renderer re-derives the world box every frame, so there
 * is nothing to invalidate. Write into the vectors (`vec3.copy(v, decal.size)`)
 * rather than reassigning them — they are readonly references.
 */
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

/**
 * The scene's decal director — `scene.decals`, a peer of `scene.physics` and
 * `scene.audio`. Owns the live decal registry, the GPU textures of the
 * materials it created, world→local placement conversion and lifetime ticking.
 *
 * The per-frame GPU work (world-box resolution, frustum culling, priority
 * sort, instance upload) lives renderer-side in `DecalUploader`, which reads
 * `decals` every frame. Registering a decal therefore allocates nothing, so
 * decals can be created before the first render or during scene construction.
 *
 * Rendering requires the deferred pipeline: the `decal` stage sits between
 * `geometry` and `lighting` and rewrites the G-buffer, which
 * `createAlbedoPipeline` does not have. `initEngine` defaults to
 * `createDeferredPipeline`, so runtime games and exports render decals with no
 * extra setup.
 */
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
    /**
     * Capacity cap, 256 by default — the GPU instance buffer holds
     * `MAX_DECALS` entries and the uploader draws at most that many per frame
     * after culling and sorting, so raising it past `MAX_DECALS` only grows the
     * CPU-side list.
     */
    maxDecals: number
    /**
     * When true (the default) registering past `maxDecals` destroys the oldest
     * decal to make room — what gameplay decals want, since impacts accumulate
     * without bound and `spawnAt` should never fail. Set false for a hard cap
     * instead: the incoming decal is destroyed and a one-time warning logged.
     */
    evictOldest: boolean

    /**
     * Called by the `Decal` constructor. Enforces `maxDecals`/`evictOldest`,
     * so a rejected decal comes back already destroyed (`decal.alive` false).
     */
    registerDecal: (decal: IDecal) => void
    /** called by `Decal.destroy()`; idempotent */
    unregisterDecal: (decal: IDecal) => void
    /** every decal attached to one GameObject */
    forGameObject: (gameObject: IGameObject) => IDecal[]
    /**
     * Converts a world-space placement (a raycast hit, typically) into the
     * receiver node's local frame, deriving the roll that keeps the decal
     * upright with respect to `up`. Used by `spawnAt` and
     * `Decal.placeFromWorld`; call it yourself when you do your own raycasting.
     */
    toLocalPlacement: (
        gameObject: IGameObject,
        worldPosition: Vec3,
        worldNormal: Vec3,
        up?: Vec3
    ) => { position: Vec3; normal: Vec3; roll: number }
    /**
     * Decodes/fetches the given images and uploads them into a GPU decal
     * material, deriving {@link IDecalMaterial.channels} from what you
     * supplied. Async because a `string` source is fetched and a `Blob`
     * decoded.
     *
     * Build materials once and share them — the renderer caches one bind group
     * per material object. The system owns the textures it uploads and
     * destroys them on {@link IDecalSystem.dispose}.
     */
    createMaterial: (init: IDecalMaterialInit) => Promise<IDecalMaterial>
    /**
     * Releases one material's GPU textures. Only affects materials this system
     * created; shared 1×1 defaults for absent channels survive, and a material
     * still referenced by a live decal must not be destroyed.
     */
    destroyMaterial: (material: IDecalMaterial) => void
    /**
     * raycasts and attaches a decal to the hit GameObject — the hit point and
     * normal are converted into the receiver's node frame, so the decal rides
     * along when the object moves. Returns undefined when nothing was hit.
     * Synchronous: pass an already-built material from `createMaterial`.
     */
    spawnAt: (
        origin: Vec3,
        direction: Vec3,
        options: IDecalSpawnOptions
    ) => IDecal | undefined
    /**
     * Advances lifetimes and destroys expired decals. Called by `Engine.step`
     * once per frame after physics, so receivers have their final poses; a
     * non-positive delta (the engine's first frame runs at dt = 0) is a no-op,
     * and so is `enabled === false`.
     */
    update: (dtSeconds: number) => void
    /** destroys every decal and every GPU texture this system uploaded */
    dispose: () => void
}

export type TDecalId = EntityID
