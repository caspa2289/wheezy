import { type IMaterial } from '../../types'
import { type IMaterialStorage } from '../../types/core/MaterialStorage'

export class MaterialStorage implements IMaterialStorage {
    #materials: Map<string, IMaterial> = new Map()

    get materials() {
        return this.#materials
    }

    dispose() {
        // materials share texture entries (deduped by id upstream), and one
        // entry can appear in several slots — destroy each owned texture once
        const destroyed = new Set<GPUTexture>()
        for (const material of this.#materials.values()) {
            for (const entry of [
                material.baseColorTexture,
                material.metallicRoughnessTexture,
                material.normalTexture,
                material.emissiveTexture,
                material.occlusionTexture,
            ]) {
                const texture = entry?.texture
                if (texture && !destroyed.has(texture)) {
                    destroyed.add(texture)
                    texture.destroy()
                }
            }
        }
        this.#materials.clear()
    }
}
