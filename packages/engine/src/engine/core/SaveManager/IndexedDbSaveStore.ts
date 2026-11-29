import type { ISaveGame, ISaveMetadata, ISaveStore } from '../../types'

interface StoredSave {
    key: string
    slot: string
    save: ISaveGame
}

export class IndexedDbSaveStore implements ISaveStore {
    #projectId: string
    #database: Promise<IDBDatabase>

    constructor(projectId: string, databaseName = 'wheezy-saves') {
        this.#projectId = projectId
        this.#database = new Promise((resolve, reject) => {
            const request = indexedDB.open(databaseName, 1)
            request.onupgradeneeded = () => {
                const database = request.result
                if (!database.objectStoreNames.contains('saves')) {
                    database.createObjectStore('saves', { keyPath: 'key' })
                }
            }
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
            request.onblocked = () =>
                reject(new Error('Save database is blocked'))
        })
    }

    async read(slot: string) {
        const stored = await this.#request<StoredSave | undefined>(
            'readonly',
            (store) => store.get(this.#key(slot))
        )
        return stored?.save
    }

    async write(slot: string, save: ISaveGame) {
        await this.#request('readwrite', (store) =>
            store.put({ key: this.#key(slot), slot, save } satisfies StoredSave)
        )
    }

    async delete(slot: string) {
        await this.#request('readwrite', (store) =>
            store.delete(this.#key(slot))
        )
    }

    async list() {
        const stored = await this.#request<StoredSave[]>('readonly', (store) =>
            store.getAll()
        )
        return stored
            .filter(({ save }) => save.projectId === this.#projectId)
            .map(
                ({ slot, save }) =>
                    ({
                        slot,
                        createdAt: save.createdAt,
                        projectId: save.projectId,
                        projectVersion: save.projectVersion,
                        activeSceneId: save.activeSceneId,
                    }) satisfies ISaveMetadata
            )
    }

    #key(slot: string) {
        return `${this.#projectId}:${slot}`
    }

    async #request<T>(
        mode: IDBTransactionMode,
        operation: (store: IDBObjectStore) => IDBRequest<T>
    ): Promise<T> {
        const database = await this.#database
        return new Promise<T>((resolve, reject) => {
            const transaction = database.transaction('saves', mode)
            const request = operation(transaction.objectStore('saves'))
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
            transaction.onerror = () => reject(transaction.error)
            transaction.onabort = () => reject(transaction.error)
        })
    }
}
