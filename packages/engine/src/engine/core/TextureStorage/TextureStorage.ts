import { DEFAULT_IMAGE_IDS, DEFAULT_SAMPLER_IDS } from '../../types'
import {
    type ITexture,
    type ITextureStorage,
} from '../../types/core/TextureStorage'

export class TextureStorage implements ITextureStorage {
    #textures: Map<string, ITexture> = new Map()

    get textures() {
        return this.#textures
    }

    get defaultBaseColor() {
        return {
            samplerId: DEFAULT_SAMPLER_IDS.baseColor,
            imageId: DEFAULT_IMAGE_IDS.baseColor,
        }
    }
    get defaultMetallicRoughness() {
        return {
            samplerId: DEFAULT_SAMPLER_IDS.metallicRoughness,
            imageId: DEFAULT_IMAGE_IDS.metallicRoughness,
        }
    }
    get defaultEmission() {
        return {
            samplerId: DEFAULT_SAMPLER_IDS.emission,
            imageId: DEFAULT_IMAGE_IDS.emission,
        }
    }
    get defaultNormal() {
        return {
            samplerId: DEFAULT_SAMPLER_IDS.normal,
            imageId: DEFAULT_IMAGE_IDS.normal,
        }
    }
    get defaultOcclusion() {
        return {
            samplerId: DEFAULT_SAMPLER_IDS.occlusion,
            imageId: DEFAULT_IMAGE_IDS.occlusion,
        }
    }

    dispose() {
        // the registry holds id references only — GPU textures are owned by
        // the materials (destroyed in MaterialStorage.dispose)
        this.#textures.clear()
    }
}
