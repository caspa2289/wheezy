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
    activated: boolean
    failed: boolean
    hasState: boolean
    state?: unknown
}

const cloneValue = (value: TScriptPropertyValue): TScriptPropertyValue =>
    Array.isArray(value) ? [...value] : value

export class ScriptSystem implements IScriptSystem {
    enabled = true

    #scene: IScene
    #records: IScriptRecord[] = []
    #recordsByComponent = new Map<IScriptComponent, IScriptRecord>()
    #updating = false
    #mutated = false
    #active = false
    #activationContext: { data?: unknown; resumed: boolean } = {
        resumed: false,
    }

    constructor(scene: IScene) {
        this.#scene = scene
    }

    register(component: IScriptComponent) {
        const record = {
            component,
            started: false,
            activated: false,
            failed: false,
            hasState: false,
        }
        this.#records.push(record)
        this.#recordsByComponent.set(component, record)
    }

    unregister(component: IScriptComponent) {
        const record = this.#recordsByComponent.get(component)
        if (!record) {
            return
        }
        this.#recordsByComponent.delete(component)
        if (this.#updating) {
            this.#mutated = true
        } else {
            this.#records.splice(this.#records.indexOf(record), 1)
        }
        this.#destroy(record)
    }

    instanceOf(component: IScriptComponent) {
        return this.#recordsByComponent.get(component)?.instance
    }

    setState(component: IScriptComponent, state: unknown) {
        const record = this.#recordsByComponent.get(component)
        if (!record) {
            return
        }
        record.state = state
        record.hasState = true
        if (record.instance) {
            record.instance.loadState?.(state)
        }
    }

    activate(context: { data?: unknown; resumed: boolean }) {
        this.#active = true
        this.#activationContext = context
        for (const record of [...this.#records]) {
            if (record.failed || !record.component.enabled) {
                continue
            }
            if (!record.instance && !this.#instantiate(record)) {
                continue
            }
            try {
                this.#start(record)
                this.#activate(record)
            } catch (error) {
                this.#fail(record, error)
            }
        }
    }

    deactivate() {
        this.#active = false
        for (const record of this.#records) {
            this.#deactivate(record)
        }
    }

    update(dt: number) {
        if (!this.enabled) {
            return
        }
        const records = this.#records
        const count = records.length
        this.#updating = true
        try {
            for (let i = 0; i < count; i++) {
                const record = records[i]!
                const component = record.component
                if (
                    record.failed ||
                    !component.enabled ||
                    !this.#recordsByComponent.has(component)
                ) {
                    continue
                }
                if (!record.instance && !this.#instantiate(record)) {
                    continue
                }
                const instance = record.instance!
                try {
                    this.#start(record)
                    if (!this.#recordsByComponent.has(component)) {
                        continue
                    }
                    this.#activate(record)
                    instance.onUpdate?.(dt)
                } catch (error) {
                    this.#fail(record, error)
                }
            }
        } finally {
            this.#updating = false
            if (this.#mutated) {
                let write = 0
                for (const record of records) {
                    if (this.#recordsByComponent.has(record.component)) {
                        records[write++] = record
                    }
                }
                records.length = write
                this.#mutated = false
            }
        }
    }

    dispose() {
        this.#active = false
        for (let i = this.#records.length - 1; i >= 0; i--) {
            this.#destroy(this.#records[i]!)
        }
        this.#records.length = 0
        this.#recordsByComponent.clear()
        this.#mutated = false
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
            if (record.hasState) {
                instance.loadState?.(record.state)
            }
            return true
        } catch (error) {
            this.#fail(record, error)
            return false
        }
    }

    #start(record: IScriptRecord) {
        if (record.started || !record.instance) {
            return
        }
        record.started = true
        record.instance.onStart?.()
    }

    #activate(record: IScriptRecord) {
        if (
            !this.#active ||
            record.activated ||
            !record.started ||
            !record.instance
        ) {
            return
        }
        record.activated = true
        record.instance.onSceneActivate?.(this.#activationContext)
    }

    #deactivate(record: IScriptRecord) {
        if (!record.activated) {
            return
        }
        record.activated = false
        try {
            record.instance?.onSceneDeactivate?.()
        } catch (error) {
            console.error(
                `Wheezy script '${this.#label(record.component)}' onSceneDeactivate failed`,
                error
            )
        }
    }

    #destroy(record: IScriptRecord) {
        this.#deactivate(record)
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
