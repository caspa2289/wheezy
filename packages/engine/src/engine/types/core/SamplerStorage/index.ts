export interface ISamplerStorage {
    samplers: Map<string, GPUSampler>
    /** scene teardown: clears the registry (GPUSamplers have no destroy) */
    dispose: () => void
}

export enum DEFAULT_SAMPLER_IDS {
    baseColor = 'defaultBaseColor',
    metallicRoughness = 'defaultMetallicRoughness',
    emission = 'defaultEmission',
    normal = 'defaultNormal',
    occlusion = 'defaultOcclusion',
}
