export interface IGameSession {
    get: <T = unknown>(key: string) => T | undefined
    set: (key: string, value: unknown) => void
    delete: (key: string) => boolean
    clear: () => void
    captureState: () => Record<string, unknown>
    restoreState: (state: Record<string, unknown>) => void
}

export const cloneState = <T>(value: T): T => {
    const serialized = JSON.stringify(value)
    if (serialized === undefined) {
        throw new Error('State must be JSON-serializable')
    }
    return JSON.parse(serialized) as T
}
