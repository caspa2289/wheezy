import {
    cloneState,
    SAVE_FORMAT,
    type ISaveGame,
    type ISaveManager,
    type ISaveManagerOptions,
    type ISaveMetadata,
    type ISaveStore,
    type IGameSession,
    type ISceneManager,
} from '../../types'

const metadata = (slot: string, save: ISaveGame): ISaveMetadata => ({
    slot,
    createdAt: save.createdAt,
    projectId: save.projectId,
    projectVersion: save.projectVersion,
    activeSceneId: save.activeSceneId,
})

export class MemorySaveStore implements ISaveStore {
    #saves = new Map<string, ISaveGame>()

    async read(slot: string) {
        const save = this.#saves.get(slot)
        return save ? cloneState(save) : undefined
    }

    async write(slot: string, save: ISaveGame) {
        this.#saves.set(slot, cloneState(save))
    }

    async delete(slot: string) {
        this.#saves.delete(slot)
    }

    async list() {
        return [...this.#saves].map(([slot, save]) => metadata(slot, save))
    }
}

export class SaveManager implements ISaveManager {
    #scenes: ISceneManager
    #session: IGameSession
    #projectId: string
    #projectVersion: string
    #store: ISaveStore

    constructor(
        scenes: ISceneManager,
        session: IGameSession,
        options: ISaveManagerOptions
    ) {
        this.#scenes = scenes
        this.#session = session
        this.#projectId = options.projectId
        this.#projectVersion = options.projectVersion ?? '0'
        this.#store = options.store ?? new MemorySaveStore()
    }

    capture(): ISaveGame {
        const state = this.#scenes.captureState()
        return {
            format: SAVE_FORMAT,
            projectId: this.#projectId,
            projectVersion: this.#projectVersion,
            createdAt: new Date().toISOString(),
            activeSceneId: state.activeSceneId,
            session: this.#session.captureState(),
            scenes: state.scenes,
        }
    }

    async save(slot: string) {
        if (!slot) throw new Error('Save slot must not be empty')
        const save = this.capture()
        await this.#store.write(slot, save)
        return save
    }

    async load(slot: string) {
        const raw = await this.#store.read(slot)
        const save = validateSave(raw, this.#projectId)
        await this.#scenes.restoreState(
            {
                activeSceneId: save.activeSceneId,
                scenes: save.scenes,
            },
            () => this.#session.restoreState(save.session)
        )
        return save
    }

    delete(slot: string) {
        return this.#store.delete(slot)
    }

    list() {
        return this.#store.list()
    }

    useStore(store: ISaveStore) {
        this.#store = store
    }

    configure(options: ISaveManagerOptions) {
        this.#projectId = options.projectId
        this.#projectVersion = options.projectVersion ?? this.#projectVersion
        if (options.store) this.#store = options.store
    }
}

function validateSave(raw: unknown, projectId: string): ISaveGame {
    if (!raw || typeof raw !== 'object') {
        throw new Error('Invalid save game')
    }
    const save = raw as Partial<ISaveGame>
    if (save.format !== SAVE_FORMAT) {
        throw new Error(`Unsupported save format '${String(save.format)}'`)
    }
    if (save.projectId !== projectId) {
        throw new Error(
            `Save belongs to project '${String(save.projectId)}', not '${projectId}'`
        )
    }
    if (
        !save.activeSceneId ||
        !save.session ||
        typeof save.session !== 'object' ||
        !save.scenes ||
        typeof save.scenes !== 'object'
    ) {
        throw new Error('Save game is missing scene or session state')
    }
    return cloneState(save as ISaveGame)
}
