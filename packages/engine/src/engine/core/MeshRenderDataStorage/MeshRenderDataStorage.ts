import {
    type IMeshRenderData,
    type IMeshRenderDataStorage,
} from '../../types/core/MeshRenderDataStorage'

export class MeshRenderDataStorage implements IMeshRenderDataStorage {
    #data: Map<string, IMeshRenderData> = new Map()

    get data() {
        return this.#data
    }

    dispose() {
        // the GPU objects behind the entries are destroyed by
        // Renderer.releaseScene before this runs (see Scene.dispose)
        this.#data.clear()
    }
}
