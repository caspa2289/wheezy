import { type Vec3 } from 'wgpu-matrix'
import { type IAnimator } from '../animation'
import { type EntityType, type IEntity, EntityTypes } from '../Entity'
import { type IGameObject } from '../GameObject'
import { type IMesh } from '../Mesh'
import { type ICollider, type IRigidBody } from '../physics'
import { type IDecal } from '../Decal'
import { type IScriptComponent } from '../scripting'
import { type ITransform } from '../Transform'
import { type IAudioListener, type IAudioSource } from '../audio'

/** property editor kinds — what a UI should render for an `IPropertySchema` */
export type TPropertyKind =
    'number' | 'boolean' | 'string' | 'vec3' | 'color' | 'select' | 'node'

export type TPropertyValue =
    number | boolean | string | Vec3 | [number, number, number] | null

/**
 * One introspectable property of a component (or camera), consumed by editor
 * inspectors to build property grids generically. Live accessors — `get`
 * returns the current value (vec3/color values are clones, safe to hold),
 * `set` writes it back; a schema WITHOUT `set` is read-only. This drives UI
 * only — scene-document serialization stays explicit per component type.
 */
export interface IPropertySchema {
    /** unique within the component; stable across calls */
    key: string
    /** human-readable label */
    label: string
    kind: TPropertyKind
    get: () => TPropertyValue
    set?: (value: TPropertyValue) => void
    /** 'select' only: the allowed string values */
    options?: string[]
    /** optional numeric editing hints */
    min?: number
    max?: number
    step?: number
}

export interface IComponent<T extends EntityType> extends IEntity<T> {
    parent: IGameObject
    /**
     * property schemas for editor inspectors — the component's editable (or
     * read-only) surface. The base returns []; components with meaningful
     * properties override. Called on demand, not per frame.
     */
    describe: () => IPropertySchema[]
    /**
     * teardown hook: unregisters the component from any engine system it
     * joined in its constructor (physics, animation) and removes it from
     * its GameObject. Called by `Scene.destroyGameObject`/`Scene.dispose`;
     * may also be called directly to detach a single component.
     */
    destroy: () => void
}

/**
 * EntityType → public component interface, for GameObject.getComponent(s).
 * Types without an entry (light, material, gameObject) fall back to the
 * base IComponent<T>.
 */
export interface IComponentTypeMap {
    [EntityTypes.transform]: ITransform
    [EntityTypes.mesh]: IMesh
    [EntityTypes.animator]: IAnimator
    [EntityTypes.rigidBody]: IRigidBody
    [EntityTypes.collider]: ICollider
    [EntityTypes.decal]: IDecal
    [EntityTypes.script]: IScriptComponent
    [EntityTypes.audioListener]: IAudioListener
    [EntityTypes.audioSource]: IAudioSource
}

export type TComponentOfType<T extends EntityTypes> =
    T extends keyof IComponentTypeMap ? IComponentTypeMap[T] : IComponent<T>
