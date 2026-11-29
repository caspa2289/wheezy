import { mat4, vec3, type Vec3 } from 'wgpu-matrix'
import {
    type EntityID,
    EntityTypes,
    type IAnimator,
    type IComponent,
    type IGameObject,
    type ITransform,
    type TComponentOfType,
} from '../../types'
import { Entity } from '../Entity'

export class GameObject
    extends Entity<EntityTypes.gameObject>
    implements IGameObject
{
    #name: string
    #components = new Map() as Map<EntityID, IComponent<EntityTypes>>
    #transform?: ITransform

    constructor() {
        super(EntityTypes.gameObject)
        this.#name = `GameObject ${super.id}`
    }

    get name() {
        return this.#name
    }

    set name(value: string) {
        this.#name = value
    }

    get components() {
        return this.#components
    }

    get transform() {
        return this.#transform as ITransform
    }

    get animator(): IAnimator | undefined {
        return this.getComponent(EntityTypes.animator)
    }

    public addComponent(component: IComponent<EntityTypes>) {
        this.#components.set(component.id, component)
        if (component.type === EntityTypes.transform) {
            this.#transform = component as ITransform
        }
    }

    public removeComponent(id: EntityID) {
        if (this.#transform?.id === id) {
            this.#transform = undefined
        }
        this.#components.delete(id)
    }

    public getComponent<T extends EntityTypes>(
        type: T
    ): TComponentOfType<T> | undefined {
        // for-of, not spread+find: the renderer traversal reads components
        // per node per frame and must not allocate
        for (const component of this.#components.values()) {
            if (component.type === type) {
                return component as TComponentOfType<T>
            }
        }
        return undefined
    }

    public getComponents<T extends EntityTypes>(
        type: T
    ): TComponentOfType<T>[] {
        const result: TComponentOfType<T>[] = []
        for (const component of this.#components.values()) {
            if (component.type === type) {
                result.push(component as TComponentOfType<T>)
            }
        }
        return result
    }

    /**
     * Rotates the object so its forward axis (−Z, the direction a camera
     * attached here looks) points at the target. Translation is preserved,
     * roll resets to zero and the matrix's rotation is replaced wholesale
     * (any scale in it is lost).
     */
    public pointAt(target: Vec3) {
        const transform = this.transform
        if (!transform) {
            return
        }

        const position = vec3.copy(transform.position)
        const back = vec3.normalize(vec3.sub(position, target))
        // yaw/pitch decomposition of the back axis — the PerspectiveCamera
        // convention; the recomposed matrix has its column 2 along `back`
        const yaw = Math.atan2(back[0]!, back[2]!)
        const pitch = -Math.asin(back[1]!)
        mat4.copy(mat4.rotateX(mat4.rotationY(yaw), pitch), transform.matrix)
        vec3.copy(position, transform.position)
    }
}
