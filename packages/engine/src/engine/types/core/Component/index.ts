import { type IAnimator } from '../animation'
import { type EntityType, type IEntity, EntityTypes } from '../Entity'
import { type IGameObject } from '../GameObject'
import { type IMesh } from '../Mesh'
import { type ICollider, type IRigidBody } from '../physics'
import { type ITransform } from '../Transform'

export interface IComponent<T extends EntityType> extends IEntity<T> {
    parent: IGameObject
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
}

export type TComponentOfType<T extends EntityTypes> =
    T extends keyof IComponentTypeMap ? IComponentTypeMap[T] : IComponent<T>
