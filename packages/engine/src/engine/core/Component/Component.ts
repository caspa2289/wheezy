import { EntityTypes, type IComponent, type IPropertySchema } from '../../types'
import { Entity } from '../Entity'

export class Component<T extends EntityTypes>
    extends Entity<T>
    implements IComponent<T>
{
    #parent: IComponent<T>['parent']

    constructor(parent: IComponent<T>['parent'], componentType: T) {
        super(componentType)
        this.#parent = parent
        this.#parent.addComponent(this)
    }

    get parent() {
        return this.#parent
    }

    /**
     * Property schemas for editor inspectors — the base has none; components
     * with meaningful editable properties override this.
     */
    describe(): IPropertySchema[] {
        return []
    }

    /**
     * Removes the component from its GameObject. Components that registered
     * with an engine system override this to unregister first (calling
     * `super.destroy()`); GPU-resource release lives with the owner of the
     * resource (see `Scene.destroyGameObject`).
     */
    destroy() {
        this.#parent.removeComponent(this.id)
    }
}
