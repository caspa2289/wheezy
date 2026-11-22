import { vec3, type Vec3 } from 'wgpu-matrix'
import {
    EntityTypes,
    type ICollider,
    type IColliderProps,
    type ICollisionLayerMask,
    type IGameObject,
    type IPhysicsSystem,
    type TColliderHandle,
    type TColliderShape,
} from '../../../types'
import { Component } from '../../Component'
import { DEFAULT_COLLISION_LAYERS } from '../CollisionLayers'

/**
 * Collision-shape component. Requires a RigidBody on the same GameObject,
 * created BEFORE the collider (the body handle anchors the shape in the
 * backend world). Several colliders per body are legal.
 */
export class Collider
    extends Component<EntityTypes.collider>
    implements ICollider
{
    readonly shape: TColliderShape
    readonly offset: Vec3
    readonly layers: ICollisionLayerMask
    readonly density?: number
    handle?: TColliderHandle

    constructor(
        parent: IGameObject,
        physics: IPhysicsSystem,
        props: IColliderProps
    ) {
        super(parent, EntityTypes.collider)

        if (!parent.getComponent(EntityTypes.rigidBody)) {
            throw new Error(
                'Wheezy physics: Collider requires a RigidBody on the same GameObject — create the RigidBody first'
            )
        }

        this.shape = props.shape
        this.offset = props.offset ? vec3.copy(props.offset) : vec3.create()
        this.layers = props.layers ?? { ...DEFAULT_COLLISION_LAYERS }
        this.density = props.density
        physics.registerCollider(this)
    }
}
