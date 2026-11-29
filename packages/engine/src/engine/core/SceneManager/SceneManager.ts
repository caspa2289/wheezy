import type {
    ISceneChangeOptions,
    ISceneDefinition,
    ISceneManager,
    ISceneManagerEvent,
    ISceneManagerHost,
    ISceneManagerSnapshot,
    TSceneManagerEvent,
} from '../../types'
import { cloneState } from '../../types'
import type { IScene } from '../../types'

interface SceneRecord {
    definition: ISceneDefinition
    scene?: IScene
    state?: unknown
    loading?: Promise<IScene>
    activated: boolean
}

export class SceneManager implements ISceneManager {
    #host: ISceneManagerHost
    #records = new Map<string, SceneRecord>()
    #listeners = new Map<
        TSceneManagerEvent,
        Set<(event: ISceneManagerEvent) => void>
    >()
    #queue: Promise<void> = Promise.resolve()
    #activeId?: string
    #controllers = new Set<AbortController>()
    #disposed = false

    constructor(host: ISceneManagerHost) {
        this.#host = host
    }

    get activeId() {
        return this.#activeId
    }

    get active() {
        return this.#activeId
            ? this.#records.get(this.#activeId)?.scene
            : undefined
    }

    register(sceneId: string, definition: ISceneDefinition) {
        if (!sceneId) {
            throw new Error('Scene id must not be empty')
        }
        if (this.#records.has(sceneId)) {
            throw new Error(`Scene '${sceneId}' is already registered`)
        }
        this.#records.set(sceneId, { definition, activated: false })
    }

    unregister(sceneId: string) {
        const record = this.#records.get(sceneId)
        if (!record) {
            return
        }
        if (record.scene || record.loading) {
            throw new Error(`Cannot unregister loaded scene '${sceneId}'`)
        }
        this.#records.delete(sceneId)
    }

    async preload(sceneId: string): Promise<IScene> {
        const record = this.#record(sceneId)
        return this.#load(sceneId, record)
    }

    change(sceneId: string, options?: ISceneChangeOptions): Promise<IScene> {
        return this.#enqueue(() => this.#change(sceneId, options))
    }

    activate(sceneId: string, options?: ISceneChangeOptions) {
        return this.change(sceneId, options)
    }

    unload(sceneId: string): Promise<void> {
        return this.#enqueue(async () => {
            const record = this.#record(sceneId)
            const scene = record.scene ?? (await record.loading)
            if (!scene) {
                record.state = undefined
                return
            }
            if (this.#activeId === sceneId) {
                scene.deactivate?.()
                this.#host.setScene(undefined)
                this.#activeId = undefined
            }
            scene.dispose()
            record.scene = undefined
            record.state = undefined
            record.activated = false
            this.#emit('unloaded', { sceneId, scene })
        })
    }

    clear(): Promise<void> {
        return this.#enqueue(async () => {
            if (this.#activeId) {
                const active = this.#records.get(this.#activeId)?.scene
                active?.deactivate?.()
                this.#host.setScene(undefined)
                this.#activeId = undefined
            }
            const pending = [...this.#records.values()].map(
                (record) => record.loading
            )
            await Promise.all(pending.filter(Boolean))
            for (const [sceneId, record] of this.#records) {
                if (record.scene) {
                    record.scene.dispose()
                    this.#emit('unloaded', { sceneId, scene: record.scene })
                }
                record.scene = undefined
                record.state = undefined
                record.loading = undefined
                record.activated = false
            }
            this.#records.clear()
        })
    }

    captureState(): ISceneManagerSnapshot {
        if (!this.#activeId) {
            throw new Error('Cannot capture a save without an active scene')
        }
        const scenes: Record<string, unknown> = {}
        for (const [sceneId, record] of this.#records) {
            if (sceneId === this.#activeId && record.scene) {
                const state = record.scene.persistence?.captureState()
                if (state !== undefined) scenes[sceneId] = cloneState(state)
            } else if (record.state !== undefined && record.state !== null) {
                scenes[sceneId] = cloneState(record.state)
            } else if (record.scene?.persistence) {
                const state = record.scene.persistence.captureState()
                if (state !== undefined) scenes[sceneId] = cloneState(state)
            }
        }
        return { activeSceneId: this.#activeId, scenes }
    }

    restoreState(
        state: ISceneManagerSnapshot,
        onCommit?: () => void
    ): Promise<void> {
        return this.#enqueue(async () => {
            const target = this.#record(state.activeSceneId)
            let staged: IScene | undefined
            try {
                staged = await target.definition.load({
                    sceneId: state.activeSceneId,
                    signal: new AbortController().signal,
                })
                const targetState = state.scenes[state.activeSceneId]
                if (targetState !== undefined && staged.persistence) {
                    await staged.persistence.restoreState(targetState)
                }
            } catch (error) {
                staged?.dispose()
                throw error
            }

            await Promise.resolve()
            if (this.#activeId) {
                const current = this.#records.get(this.#activeId)?.scene
                current?.deactivate?.()
            }
            this.#host.setScene(undefined)
            for (const record of this.#records.values()) {
                record.scene?.dispose()
                record.scene = undefined
                record.loading = undefined
                record.state = undefined
                record.activated = false
            }
            for (const [sceneId, snapshot] of Object.entries(state.scenes)) {
                const record = this.#records.get(sceneId)
                if (record) record.state = cloneState(snapshot)
            }
            onCommit?.()
            target.scene = staged
            target.state = undefined
            this.#host.setScene(staged)
            this.#activeId = state.activeSceneId
            staged.activate?.({ resumed: true })
            target.activated = true
            this.#emit('activated', {
                sceneId: state.activeSceneId,
                scene: staged,
            })
        })
    }

    dispose() {
        this.#disposed = true
        for (const controller of this.#controllers) controller.abort()
        this.#controllers.clear()
        if (this.#activeId) {
            this.#records.get(this.#activeId)?.scene?.deactivate?.()
            this.#activeId = undefined
        }
        this.#host.setScene(undefined)
        for (const record of this.#records.values()) {
            record.scene?.dispose()
            record.scene = undefined
            record.state = undefined
            record.activated = false
        }
        this.#records.clear()
        this.#listeners.clear()
    }

    on(
        event: TSceneManagerEvent,
        callback: (event: ISceneManagerEvent) => void
    ) {
        let listeners = this.#listeners.get(event)
        if (!listeners) {
            listeners = new Set()
            this.#listeners.set(event, listeners)
        }
        listeners.add(callback)
        return () => listeners.delete(callback)
    }

    async #change(sceneId: string, options?: ISceneChangeOptions) {
        const target = this.#record(sceneId)
        const incoming = await this.#load(sceneId, target)
        if (this.#activeId === sceneId && target.scene === incoming) {
            return incoming
        }

        // Always yield once so a transition requested by a script cannot
        // dispose the active scene in the middle of Engine.step().
        await Promise.resolve()

        const outgoingId = this.#activeId
        const outgoing = outgoingId ? this.#records.get(outgoingId) : undefined
        const outgoingScene = outgoing?.scene
        if (outgoingId && outgoing && outgoingScene) {
            const mode =
                options?.outgoing ?? outgoing.definition.persistence ?? 'reset'
            outgoingScene.deactivate?.()
            this.#emit('deactivated', {
                sceneId: outgoingId,
                scene: outgoingScene,
            })
            if (mode === 'snapshot') {
                outgoing.state =
                    outgoingScene.persistence?.captureState() ?? null
            } else if (mode === 'reset') {
                outgoing.state = undefined
            }
            this.#host.setScene(undefined)
            this.#activeId = undefined
            if (mode !== 'suspend') {
                outgoingScene.dispose()
                outgoing.scene = undefined
                this.#emit('unloaded', {
                    sceneId: outgoingId,
                    scene: outgoingScene,
                })
            }
        }

        target.scene = incoming
        this.#host.setScene(incoming)
        this.#activeId = sceneId
        const resumed = target.activated
        incoming.activate?.({ data: options?.data, resumed })
        target.activated = true
        this.#emit('activated', { sceneId, scene: incoming })
        return incoming
    }

    async #load(sceneId: string, record: SceneRecord): Promise<IScene> {
        if (record.scene) {
            return record.scene
        }
        if (record.loading) {
            return record.loading
        }
        const controller = new AbortController()
        this.#controllers.add(controller)
        this.#emit('load-start', { sceneId })
        const loading = (async () => {
            let scene: IScene | undefined
            try {
                scene = await record.definition.load({
                    sceneId,
                    signal: controller.signal,
                })
                if (this.#disposed) {
                    throw new Error('Scene manager was disposed during loading')
                }
                if (record.state !== undefined && scene.persistence) {
                    await scene.persistence.restoreState(record.state)
                }
                record.scene = scene
                this.#emit('load-complete', { sceneId, scene })
                return scene
            } catch (error) {
                scene?.dispose()
                this.#emit('load-error', { sceneId, error })
                throw error
            } finally {
                this.#controllers.delete(controller)
                record.loading = undefined
            }
        })()
        record.loading = loading
        return loading
    }

    #record(sceneId: string): SceneRecord {
        const record = this.#records.get(sceneId)
        if (!record) {
            throw new Error(`Unknown scene '${sceneId}'`)
        }
        return record
    }

    #enqueue<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.#queue.then(operation)
        this.#queue = result.then(
            () => undefined,
            () => undefined
        )
        return result
    }

    #emit(event: TSceneManagerEvent, payload: ISceneManagerEvent) {
        for (const callback of this.#listeners.get(event) ?? []) {
            try {
                callback(payload)
            } catch (error) {
                console.error(`Scene manager '${event}' listener failed`, error)
            }
        }
    }
}
