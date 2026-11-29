import {
    EntityTypes,
    type IPropertySchema,
    type IScriptComponent,
    type IScriptBehavior,
    type IScriptComponentOptions,
    type IScriptDefinition,
    type IScriptSystem,
    type TScriptPropertyValue,
} from '../../types'
import { Component } from '../Component'

export class ScriptComponent
    extends Component<EntityTypes.script>
    implements IScriptComponent
{
    readonly definition: IScriptDefinition
    readonly asset?: string
    readonly persistenceId?: string
    enabled: boolean
    readonly properties: Record<string, TScriptPropertyValue>
    resolveNode: IScriptComponent['resolveNode']

    #system: IScriptSystem

    constructor(
        parent: IScriptComponent['parent'],
        system: IScriptSystem,
        definition: IScriptDefinition,
        options?: IScriptComponentOptions
    ) {
        super(parent, EntityTypes.script)
        this.definition = definition
        this.asset = options?.asset
        this.persistenceId = options?.persistenceId
        this.enabled = options?.enabled ?? true
        this.properties = { ...(options?.properties ?? {}) }
        this.resolveNode = options?.resolveNode ?? (() => undefined)
        this.#system = system
        system.register(this)
    }

    get behavior(): IScriptBehavior | undefined {
        return this.#system.instanceOf(this)
    }

    override describe(): IPropertySchema[] {
        const schemas: IPropertySchema[] = [
            {
                key: 'enabled',
                label: 'Enabled',
                kind: 'boolean',
                get: () => this.enabled,
                set: (value) => {
                    this.enabled = Boolean(value)
                },
            },
        ]
        for (const [key, definition] of Object.entries(
            this.definition.properties ?? {}
        )) {
            schemas.push({
                key,
                label: key,
                kind: definition.kind,
                options: definition.options,
                min: definition.min,
                max: definition.max,
                step: definition.step,
                get: () =>
                    Object.hasOwn(this.properties, key)
                        ? this.properties[key]!
                        : (definition.default ?? null),
                set: (value) => {
                    this.properties[key] =
                        definition.kind === 'vec3'
                            ? [
                                  Number((value as ArrayLike<number>)[0]),
                                  Number((value as ArrayLike<number>)[1]),
                                  Number((value as ArrayLike<number>)[2]),
                              ]
                            : (value as TScriptPropertyValue)
                },
            })
        }
        return schemas
    }

    override destroy() {
        this.#system.unregister(this)
        super.destroy()
    }
}
