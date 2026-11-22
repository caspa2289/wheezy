import { type Mat4, type Vec3 } from 'wgpu-matrix'
import {
    EntityTypes,
    type IGameObject,
    type IPropertySchema,
    type IPhysicsSystem,
    type IRigidBody,
    type IRigidBodyProps,
    type TRigidBodyHandle,
} from '../../../types'
import { Component } from '../../Component'

/**
 * Rigid-body component: attaches a physics body to a GameObject. Exactly
 * one RigidBody per GameObject (a second one throws — attach more Colliders
 * to the existing body instead; two bodies would fight over the single
 * Transform during pose sync). The body's initial pose is read from the
 * GameObject's Transform at registration time, and every non-static body's
 * Transform is overwritten with the simulated pose after each step (physics
 * runs after animation, so it wins contested nodes). Bodies simulate rigid —
 * the uniform world scale at creation time is captured by the PhysicsSystem
 * and re-applied to the written basis, so skinned meshes under scaled
 * ancestors (e.g. Sketchfab root matrices) keep their size.
 */
export class RigidBody
    extends Component<EntityTypes.rigidBody>
    implements IRigidBody
{
    readonly bodyType: NonNullable<IRigidBodyProps['type']>
    handle?: TRigidBodyHandle

    #physics: IPhysicsSystem

    constructor(
        parent: IGameObject,
        physics: IPhysicsSystem,
        props?: IRigidBodyProps
    ) {
        if (parent.getComponent(EntityTypes.rigidBody)) {
            throw new Error(
                'Wheezy physics: a GameObject can have only one RigidBody — attach additional Colliders to it instead'
            )
        }
        super(parent, EntityTypes.rigidBody)
        this.bodyType = props?.type ?? 'dynamic'
        this.#physics = physics
        physics.registerBody(this)
    }

    /** teleports the body, keeping its rotation; effective from the next step */
    setTranslation(value: Vec3) {
        this.#physics.setBodyTranslation(this, value)
    }

    /** teleports the body to a full pose (rotation + translation) */
    setPose(matrix: Mat4) {
        this.#physics.setBodyPose(this, matrix)
    }

    /** true while the backend has the body asleep (settled, not simulated) */
    get sleeping(): boolean {
        return this.#physics.isSleeping(this)
    }

    /**
     * editor-inspector schemas — the body type is fixed at creation (the
     * backend has no in-place type switch), so everything here is read-only
     */
    override describe(): IPropertySchema[] {
        return [
            {
                key: 'bodyType',
                label: 'Body type',
                kind: 'select',
                options: ['dynamic', 'kinematic', 'static'],
                get: () => this.bodyType,
            },
            {
                key: 'sleeping',
                label: 'Sleeping',
                kind: 'boolean',
                get: () => this.sleeping,
            },
        ]
    }

    /**
     * unregisters the body (and this GameObject's colliders) from the
     * physics world and detaches from the GameObject
     */
    override destroy() {
        this.#physics.unregisterBody(this)
        super.destroy()
    }
}
