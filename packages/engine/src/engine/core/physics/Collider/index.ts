import { vec3, type Vec3 } from 'wgpu-matrix'
import {
    EntityTypes,
    type ICollider,
    type IColliderProps,
    type ICollisionLayerMask,
    type IGameObject,
    type IPropertySchema,
    type IPhysicsSystem,
    type TColliderHandle,
    type TColliderShape,
} from '../../../types'
import { Component } from '../../Component'
import { DEFAULT_COLLISION_LAYERS } from '../CollisionLayers'

/**
 * Collision-shape component. Requires a RigidBody on the same GameObject,
 * created BEFORE the collider (the body handle anchors the shape in the
 * backend world). Several colliders per body are legal. Dimensions are
 * editable live through `reshape` (the backend swaps the shape in place);
 * everything else is construction-only.
 */
export class Collider
    extends Component<EntityTypes.collider>
    implements ICollider
{
    shape: TColliderShape
    readonly offset: Vec3
    readonly layers: ICollisionLayerMask
    readonly density?: number
    handle?: TColliderHandle

    #shapeVersion = 0
    #physics: IPhysicsSystem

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
        this.#physics = physics
        physics.registerCollider(this)
    }

    /** bumped by `reshape` — lets gizmos/caches detect dimension changes */
    get shapeVersion(): number {
        return this.#shapeVersion
    }

    /**
     * Swaps the shape of the LIVE collider (editor dimension tweaks): the
     * backend replaces its shape in place — no rebuild, no re-registration.
     * Only the primitive shapes (box/sphere/capsule/cylinder) are supported.
     */
    reshape(shape: TColliderShape) {
        this.shape = shape
        this.#shapeVersion++
        this.#physics.reshapeCollider(this, shape)
    }

    /**
     * editor-inspector schemas — the shape's DIMENSIONS are live-editable
     * via `reshape`; offset, layers and density are construction-only (the
     * backend has no in-place swap for them), so they stay read-only.
     */
    override describe(): IPropertySchema[] {
        const schemas: IPropertySchema[] = [
            {
                key: 'shape',
                label: 'Shape',
                kind: 'string',
                get: () => this.shape.type,
            },
        ]
        const shape = this.shape
        if (shape.type === 'box') {
            const axes = ['X', 'Y', 'Z'] as const
            axes.forEach((axis, index) => {
                schemas.push({
                    key: `size${axis}`,
                    label: `Size ${axis}`,
                    kind: 'number',
                    min: 0.001,
                    step: 0.1,
                    get: () => shape.halfExtents[index]! * 2,
                    set: (value) => {
                        const halfExtents = vec3.clone(shape.halfExtents)
                        halfExtents[index] = Math.max(
                            0.0005,
                            (value as number) / 2
                        )
                        this.reshape({ type: 'box', halfExtents })
                    },
                })
            })
        } else if (
            shape.type === 'sphere' ||
            shape.type === 'capsule' ||
            shape.type === 'cylinder'
        ) {
            schemas.push({
                key: 'radius',
                label: 'Radius',
                kind: 'number',
                min: 0.001,
                step: 0.1,
                get: () => shape.radius,
                set: (value) => {
                    const radius = Math.max(0.0005, value as number)
                    this.reshape(
                        shape.type === 'sphere'
                            ? { type: 'sphere', radius }
                            : { ...shape, radius }
                    )
                },
            })
            if (shape.type !== 'sphere') {
                schemas.push({
                    key: 'height',
                    label:
                        shape.type === 'capsule'
                            ? 'Height (cylinder)'
                            : 'Height',
                    kind: 'number',
                    min: 0.001,
                    step: 0.1,
                    get: () => shape.halfHeight * 2,
                    set: (value) => {
                        this.reshape({
                            ...shape,
                            halfHeight: Math.max(0.0005, value as number) / 2,
                        })
                    },
                })
            }
        }
        schemas.push(
            {
                key: 'layersMembership',
                label: 'Layers: membership',
                kind: 'number',
                get: () => this.layers.membership,
            },
            {
                key: 'layersFilter',
                label: 'Layers: filter',
                kind: 'number',
                get: () => this.layers.filter,
            }
        )
        if (this.density !== undefined) {
            schemas.push({
                key: 'density',
                label: 'Density',
                kind: 'number',
                get: () => this.density!,
            })
        }
        return schemas
    }

    /** unregisters from the physics world and detaches from the GameObject */
    override destroy() {
        this.#physics.unregisterCollider(this)
        super.destroy()
    }
}
