import { vec3, type Vec3 } from 'wgpu-matrix'
import {
    EntityTypes,
    type IDecal,
    type IDecalMaterial,
    type IDecalProps,
    type IDecalSystem,
    type IGameObject,
    type IPropertySchema,
} from '../../types'
import { Component } from '../Component'
import { DECAL_DEFAULT_ANGLE_FADE_DEGREES } from '../Renderer/constants'

const RAD_TO_DEG = 180 / Math.PI
const DEG_TO_RAD = Math.PI / 180

/**
 * A projected material patch blended into the G-buffer of whatever surface its
 * box overlaps — bullet holes, scorch marks, blood, paint. Several decals per
 * GameObject are legal (they are ordinary components, so they live side by side
 * in the GameObject's component map).
 *
 * Position, projection axis and size are LOCAL to the parent node's transform
 * (the Collider.offset convention), and the renderer resolves the world box
 * every frame — so a decal on a moving, simulated or animated object rides
 * along with no CPU reprojection. The projection axis is the direction OUT of
 * the receiving surface (a raycast hit normal, not the ray direction).
 *
 * @example
 * ```ts
 * const material = await scene.decals.createMaterial({
 *     baseColor: 'assets/hole.png',
 *     normal: 'assets/hole-n.png',
 * })
 * // one call: raycast, convert to node-local, attach to what was hit
 * scene.decals.spawnAt(origin, direction, { material, size: vec3.create(0.3, 0.3, 0.5) })
 * // or place it yourself, in the node's own frame
 * new Decal(wall, scene.decals, {
 *     material,
 *     position: vec3.create(0, 1.2, 0.5),
 *     normal: vec3.create(0, 0, 1),
 *     size: vec3.create(0.3, 0.3, 0.5),
 *     lifetime: 10,
 * })
 * ```
 *
 * @see IDecalProps for every option and the local-units caveat
 * @see IDecalSystem for the deferred-pipeline requirement and material reuse
 */
export class Decal extends Component<EntityTypes.decal> implements IDecal {
    material: IDecalMaterial
    readonly position: Vec3
    readonly normal: Vec3
    readonly size: Vec3
    roll: number
    opacity: number
    readonly fadeTime: number
    priority: number
    angleFade: number
    remaining = Infinity
    /** world box matrix, rewritten by the renderer's decal uploader each frame */
    readonly worldMatrix = new Float32Array(16)

    #lifetime?: number
    #decals: IDecalSystem
    #destroyed = false

    constructor(parent: IGameObject, decals: IDecalSystem, props: IDecalProps) {
        super(parent, EntityTypes.decal)

        this.material = props.material
        this.position = props.position
            ? vec3.copy(props.position)
            : vec3.create()
        // a degenerate axis would collapse the box basis — fall back to the
        // node's +Z rather than producing NaNs on the GPU
        const normal = props.normal ?? vec3.create(0, 0, 1)
        this.normal =
            vec3.len(normal) > 1e-6
                ? vec3.normalize(normal)
                : vec3.create(0, 0, 1)
        this.roll = props.roll ?? 0
        this.size = props.size ? vec3.copy(props.size) : vec3.create(1, 1, 1)
        this.opacity = props.opacity ?? 1
        // the setter also arms `remaining`
        this.lifetime = props.lifetime
        this.fadeTime = Math.max(0, props.fadeTime ?? 0.5)
        this.priority = props.priority ?? 0
        this.angleFade = props.angleFade ?? DECAL_DEFAULT_ANGLE_FADE_DEGREES
        this.#decals = decals
        decals.registerDecal(this)
    }

    get lifetime(): number | undefined {
        return this.#lifetime
    }

    /** re-arms the countdown, so editing it live takes effect immediately */
    set lifetime(value: number | undefined) {
        this.#lifetime = value
        this.remaining = value ?? Infinity
    }

    get alive(): boolean {
        return !this.#destroyed && this.remaining > 0 && this.opacity > 0
    }

    get fade(): number {
        if (this.remaining === Infinity || this.fadeTime <= 0) {
            return 1
        }
        return Math.min(1, Math.max(0, this.remaining / this.fadeTime))
    }

    /**
     * Re-aims the decal from a world-space point and surface normal (a
     * raycast hit), converting both into the parent node's frame. `up`
     * controls the roll — it defaults to world +Y.
     */
    placeFromWorld(worldPosition: Vec3, worldNormal: Vec3, up?: Vec3) {
        const local = this.#decals.toLocalPlacement(
            this.parent,
            worldPosition,
            worldNormal,
            up
        )
        vec3.copy(local.position, this.position)
        vec3.copy(local.normal, this.normal)
        this.roll = local.roll
    }

    override describe(): IPropertySchema[] {
        return [
            {
                key: 'size',
                label: 'Size',
                kind: 'vec3',
                get: () => vec3.clone(this.size),
                set: (value) => {
                    vec3.copy(value as Vec3, this.size)
                },
            },
            {
                key: 'position',
                label: 'Local Position',
                kind: 'vec3',
                get: () => vec3.clone(this.position),
                set: (value) => {
                    vec3.copy(value as Vec3, this.position)
                },
            },
            {
                key: 'normal',
                label: 'Local Normal',
                kind: 'vec3',
                get: () => vec3.clone(this.normal),
                set: (value) => {
                    const next = value as Vec3
                    if (vec3.len(next) > 1e-6) {
                        vec3.copy(vec3.normalize(next), this.normal)
                    }
                },
            },
            {
                key: 'roll',
                label: 'Roll (°)',
                kind: 'number',
                step: 1,
                get: () => this.roll * RAD_TO_DEG,
                set: (value) => {
                    this.roll = (value as number) * DEG_TO_RAD
                },
            },
            {
                key: 'opacity',
                label: 'Opacity',
                kind: 'number',
                min: 0,
                max: 1,
                step: 0.05,
                get: () => this.opacity,
                set: (value) => {
                    this.opacity = Math.min(1, Math.max(0, value as number))
                },
            },
            {
                key: 'angleFade',
                label: 'Angle Fade (°)',
                kind: 'number',
                min: 0,
                max: 90,
                step: 1,
                get: () => this.angleFade,
                set: (value) => {
                    this.angleFade = Math.min(90, Math.max(0, value as number))
                },
            },
            {
                key: 'priority',
                label: 'Priority',
                kind: 'number',
                step: 1,
                get: () => this.priority,
                set: (value) => {
                    this.priority = Math.round(value as number)
                },
            },
            {
                key: 'lifetime',
                label: 'Lifetime (s)',
                kind: 'number',
                min: -1,
                step: 1,
                // -1 reads as "permanent"; lifetimes only tick when the decal
                // system is enabled, i.e. not while editing in the editor
                get: () =>
                    this.lifetime === undefined ? -1 : Number(this.lifetime),
                set: (value) => {
                    const seconds = value as number
                    this.lifetime = seconds < 0 ? undefined : seconds
                },
            },
        ]
    }

    /** unregisters from the scene's decal system and detaches from the node */
    override destroy() {
        this.#destroyed = true
        this.#decals.unregisterDecal(this)
        super.destroy()
    }
}
