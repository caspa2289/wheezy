export interface ITextureStorage {
    textures: Map<string, ITexture>
    defaultBaseColor: ITexture
    defaultMetallicRoughness: ITexture
    defaultEmission: ITexture
    defaultNormal: ITexture
    defaultOcclusion: ITexture
    /** scene teardown: clears the id registry (GPU textures are owned by materials) */
    dispose: () => void
}

export interface ITexture {
    samplerId: string
    imageId: string
}
