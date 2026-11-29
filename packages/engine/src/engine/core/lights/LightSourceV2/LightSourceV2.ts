import { mat4, type Mat4, vec3, type Vec3 } from 'wgpu-matrix'
import { Component } from '../../Component'
import {
    EntityTypes,
    type IGameObject,
    type IPropertySchema,
} from '../../../types'

export enum LIGHT_SOURCE_TYPES {
    directional = 'directional',
    point = 'point',
    spot = 'spot',
}

export type TLightSourceType = keyof typeof LIGHT_SOURCE_TYPES

export interface ILightSourceV2 {
    color: Vec3
    intensity: number
    castShadow: boolean
    lightType: TLightSourceType
    parent: IGameObject
    /** debug marker managed by LightGizmo.sync — do not set manually */
    gizmo?: IGameObject
    /**
     * world position the debug gizmo pins to; null means no gizmo. Point/spot
     * return their resolved world position, directional the world origin
     * (their pointAt anchor).
     */
    gizmoPosition: Vec3 | null

    /**
     * Refreshes the light's resolved world pose from its parent's world
     * matrix. Called once per light per frame by LightUploader.resolvePoses
     * before any consumer (GPU upload, shadows, gizmos) reads the world
     * position/direction.
     */
    updateWorldPose: (parentWorld: Mat4) => void

    /**
     * Writes the flat float layout uploaded to the GPU into `dst` at `offset`
     * (elementCount floats — see the light byte strides in
     * Renderer/constants.ts). Called once per light per frame by the
     * LightUploader; the shadow-caster and range pad slots are patched after.
     */
    fillLightData: (dst: Float32Array, offset: number) => void

    /**
     * detaches the light from its GameObject (Component contract). Scene
     * light-array removal and gizmo release are handled by
     * `Scene.destroyGameObject`/`Scene.dispose`.
     */
    destroy: () => void
}

export interface ILightSourceV2Props {
    color?: Vec3
    intensity?: number
    castShadow?: boolean
    lightType: TLightSourceType
    parent: IGameObject
}

export abstract class LightSourceV2
    extends Component<EntityTypes.light>
    implements ILightSourceV2
{
    //color and intensity
    color: Vec3
    intensity: number
    castShadow: boolean
    gizmo?: IGameObject
    /** the parent's resolved world matrix — refreshed by updateWorldPose */
    readonly parentWorld = mat4.identity()
    #lightType: TLightSourceType

    constructor(props: ILightSourceV2Props) {
        super(props.parent, EntityTypes.light)

        this.#lightType = props.lightType
        this.color = props.color ?? vec3.create(1, 1, 1)
        this.intensity = props.intensity ?? 1
        this.castShadow = props.castShadow ?? true
    }

    get lightType() {
        return this.#lightType
    }

    get gizmoPosition(): Vec3 | null {
        return null
    }

    updateWorldPose(parentWorld: Mat4) {
        mat4.copy(parentWorld, this.parentWorld)
    }

    /** editor-inspector schemas: the shared color/intensity surface */
    override describe(): IPropertySchema[] {
        return [
            {
                key: 'color',
                label: 'Color',
                kind: 'color',
                get: () => vec3.clone(this.color),
                set: (value) => {
                    vec3.copy(value as Vec3, this.color)
                },
            },
            {
                key: 'intensity',
                label: 'Intensity',
                kind: 'number',
                min: 0,
                get: () => this.intensity,
                set: (value) => {
                    this.intensity = value as number
                },
            },
            {
                key: 'castShadow',
                label: 'Cast shadow',
                kind: 'boolean',
                get: () => this.castShadow,
                set: (value) => {
                    this.castShadow = Boolean(value)
                },
            },
        ]
    }

    abstract fillLightData(dst: Float32Array, offset: number): void
}
