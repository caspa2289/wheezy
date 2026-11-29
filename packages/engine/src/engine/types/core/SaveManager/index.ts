import type { ISceneManager } from '../SceneManager'
import type { IGameSession } from '../GameSession'

export const SAVE_FORMAT = 'wheezy-save/1'

export interface ISaveGame {
    format: typeof SAVE_FORMAT
    projectId: string
    projectVersion: string
    createdAt: string
    activeSceneId: string
    session: Record<string, unknown>
    scenes: Record<string, unknown>
}

export interface ISaveMetadata {
    slot: string
    createdAt: string
    projectId: string
    projectVersion: string
    activeSceneId: string
}

export interface ISaveStore {
    read: (slot: string) => Promise<unknown>
    write: (slot: string, save: ISaveGame) => Promise<void>
    delete: (slot: string) => Promise<void>
    list: () => Promise<ISaveMetadata[]>
}

export interface ISaveManager {
    capture: () => ISaveGame
    save: (slot: string) => Promise<ISaveGame>
    load: (slot: string) => Promise<ISaveGame>
    delete: (slot: string) => Promise<void>
    list: () => Promise<ISaveMetadata[]>
    useStore: (store: ISaveStore) => void
    configure: (options: ISaveManagerOptions) => void
}

export interface ISaveManagerOptions {
    projectId: string
    projectVersion?: string
    store?: ISaveStore
}

export interface ISaveManagerHost {
    scenes: ISceneManager
    session: IGameSession
}
