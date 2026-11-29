import { cloneState, type IGameSession } from '../../types'

export class GameSession implements IGameSession {
    #values = new Map<string, unknown>()

    get<T = unknown>(key: string): T | undefined {
        if (!this.#values.has(key)) {
            return undefined
        }
        return cloneState(this.#values.get(key)) as T
    }

    set(key: string, value: unknown) {
        if (!key) throw new Error('Session key must not be empty')
        this.#values.set(key, cloneState(value))
    }

    delete(key: string) {
        return this.#values.delete(key)
    }

    clear() {
        this.#values.clear()
    }

    captureState() {
        return cloneState(Object.fromEntries(this.#values))
    }

    restoreState(state: Record<string, unknown>) {
        this.#values = new Map(Object.entries(cloneState(state)))
    }
}
