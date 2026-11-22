import { type Vec3 } from 'wgpu-matrix'
import {
    EntityTypes,
    type ICharacterController,
    type ICharacterControllerOptions,
    type ICollider,
    type IGameObject,
    type IPhysicsSystem,
    type IRigidBody,
    type TCharacterControllerHandle,
} from '@wheezy/engine'

/**
 * Kinematic character movement (root-body mode): binds a character controller
 * to an existing **kinematic** `RigidBody` + `Collider` on one GameObject.
 * `move(desiredTranslation)` sweeps the translation against obstacles
 * (sliding along them, optional autostep/slope/snap tuning), applies the
 * result as the body's next kinematic pose — keeping the GameObject's current
 * Transform rotation, so mouse-look written in `onRender` survives — and
 * reports whether the character ended up grounded. Gravity, jumping and the
 * desired per-frame delta are the caller's job (see `FPSController`).
 *
 * Create after `scene.init()` resolved (the backend world must exist), with
 * the body and collider already on the GameObject:
 *
 * ```ts
 * const body = new RigidBody(player, scene.physics, { type: 'kinematic' })
 * new Collider(player, scene.physics, { shape: { type: 'capsule', halfHeight: 0.5, radius: 0.4 } })
 * const character = new CharacterController(player, scene.physics, {
 *     autostep: { maxHeight: 0.4, minWidth: 0.2 },
 *     applyImpulsesToDynamicBodies: true,
 * })
 * const grounded = character.move(vec3.create(dx, dy, dz))
 * ```
 *
 * Obstacle filtering uses the collider's own layer mask — colliders whose
 * membership the character's filter rejects are walked through.
 */
export class CharacterController implements ICharacterController {
    readonly body: IRigidBody
    readonly collider: ICollider
    handle?: TCharacterControllerHandle
    /** result of the last `move` */
    grounded = false

    #physics: IPhysicsSystem

    constructor(
        parent: IGameObject,
        physics: IPhysicsSystem,
        options?: ICharacterControllerOptions
    ) {
        const body = parent.getComponent(EntityTypes.rigidBody)
        const collider = parent.getComponent(EntityTypes.collider)
        if (!body) {
            throw new Error(
                'Wheezy physics: CharacterController requires a RigidBody on its GameObject'
            )
        }
        if (body.bodyType !== 'kinematic') {
            throw new Error(
                `Wheezy physics: CharacterController requires a kinematic RigidBody (got '${body.bodyType}')`
            )
        }
        if (!collider) {
            throw new Error(
                'Wheezy physics: CharacterController requires a Collider on its GameObject'
            )
        }

        this.body = body
        this.collider = collider
        this.#physics = physics
        this.handle = physics.createCharacterController(options)
    }

    /**
     * Sweeps `desiredTranslation` (world units this frame) and applies the
     * allowed movement; returns (and stores in `grounded`) whether the
     * character is on the ground afterwards. The visible Transform follows on
     * this frame's physics step + pose sync.
     */
    move(desiredTranslation: Vec3): boolean {
        this.grounded = this.#physics.moveCharacter(this, desiredTranslation)
        return this.grounded
    }

    /**
     * Destroys the backend controller. The body and collider components are
     * NOT touched — destroy them separately if the character is being
     * removed (`Scene.destroyGameObject` does; a lone controller `destroy`
     * does not).
     */
    destroy() {
        this.#physics.unregisterCharacterController(this)
    }
}
