import {
    type IScene,
    type IScriptBehavior,
    type IScriptComponent,
    type IScriptSystem,
    type TScriptPropertyValue,
} from '../../types'

interface IScriptRecord {
    component: IScriptComponent
    instance?: IScriptBehavior
    started: boolean
    failed: boolean
}

const cloneValue = (value: TScriptPropertyValue): TScriptPropertyValue =>
    Array.isArray(value) ? [...value] : value

export class ScriptSystem implements IScriptSystem {
    enabled = true

    #scene: IScene
    #records: IScriptRecord[] = []

    constructor(scene: IScene) {
        this.#scene = scene
    }

    register(component: IScriptComponent) {
        this.#records.push({ component, started: false, failed: false })
    }

    unregister(component: IScriptComponent) {
        const index = this.#records.findIndex(
            (record) => record.component === component
        )
        if (index === -1) {
            return
        }
        const [record] = this.#records.splice(index, 1)
        this.#destroy(record!)
    }

    instanceOf(component: IScriptComponent) {
        return this.#records.find((record) => record.component === component)
            ?.instance
    }

    update(dt: number) {
        if (!this.enabled) {
            return
        }
        const records = [...this.#records]
        for (const record of records) {
            const component = record.component
            if (
                record.failed ||
                !component.enabled ||
                !this.#records.includes(record)
            ) {
                continue
            }
            if (!record.instance && !this.#instantiate(record)) {
                continue
            }
            const instance = record.instance!
            try {
                if (!record.started) {
                    record.started = true
                    instance.onStart?.()
                    if (!this.#records.includes(record)) {
                        continue
                    }
                }
                instance.onUpdate?.(dt)
            } catch (error) {
                this.#fail(record, error)
            }
        }
    }

    dispose() {
        for (let i = this.#records.length - 1; i >= 0; i--) {
            this.#destroy(this.#records[i]!)
        }
        this.#records.length = 0
    }

    #instantiate(record: IScriptRecord): boolean {
        const { component } = record
        try {
            const instance = new component.definition() as IScriptBehavior
            const values: Record<string, TScriptPropertyValue> = {}
            for (const [key, definition] of Object.entries(
                component.definition.properties ?? {}
            )) {
                const authored = Object.hasOwn(component.properties, key)
                    ? component.properties[key]!
                    : (definition.default ?? null)
                values[key] = cloneValue(authored)
            }
            for (const [key, value] of Object.entries(component.properties)) {
                if (!(key in values)) {
                    values[key] = cloneValue(value)
                }
            }
            Object.assign(instance, {
                gameObject: component.parent,
                scene: this.#scene,
            })
            for (const [key, value] of Object.entries(values)) {
                const definition = component.definition.properties?.[key]
                const resolved =
                    definition?.kind === 'node' && typeof value === 'string'
                        ? (component.resolveNode(value) ?? null)
                        : value
                if (
                    definition?.kind === 'node' &&
                    typeof value === 'string' &&
                    !resolved
                ) {
                    console.warn(
                        `Wheezy script '${this.#label(component)}': unresolved node reference '${value}' on '${component.parent.name}'`
                    )
                }
                ;(instance as unknown as Record<string, unknown>)[key] =
                    resolved
            }
            record.instance = instance
            return true
        } catch (error) {
            this.#fail(record, error)
            return false
        }
    }

    #destroy(record: IScriptRecord) {
        if (!record.started || !record.instance) {
            return
        }
        try {
            record.instance.onDestroy?.()
        } catch (error) {
            console.error(
                `Wheezy script '${this.#label(record.component)}' onDestroy failed`,
                error
            )
        }
    }

    #fail(record: IScriptRecord, error: unknown) {
        record.failed = true
        console.error(
            `Wheezy script '${this.#label(record.component)}' disabled on '${record.component.parent.name}'`,
            error
        )
    }

    #label(component: IScriptComponent) {
        return component.asset ?? component.definition.name ?? 'anonymous'
    }
}
