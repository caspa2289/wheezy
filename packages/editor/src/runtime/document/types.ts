import { type TBodyType, type TScriptPropertyValue } from '@wheezy/engine'

/**
 * The editor-owned scene meta-format (`*.wheezy.json`, currently
 * `wheezy-scene/3`; versions 1 and 2 are normalized on load). The engine never
 * sees it — the runtime library loads it into live Scenes (edit sessions,
 * play mode and exported standalone apps all consume the same document).
 *
 * Conventions:
 * - `nodes` is a FLAT array, parents before children (the loader walks it in
 *   order; skinned-model skeleton nodes are NOT serialized — they belong to
 *   the GLB asset, only the model root node appears).
 * - transforms are the full 16-number column-major matrix (the engine's
 *   single source of truth; no euler/T-R-S recomposition ambiguity).
 * - Vec3 values are `[x, y, z]` number tuples.
 * - angles are authored DEGREES (spot cutoff, camera fov).
 */

export const SCENE_FORMAT = 'wheezy-scene/3'
export const LEGACY_SCENE_FORMATS = ['wheezy-scene/1', 'wheezy-scene/2']
export const PREFAB_FORMAT = 'wheezy-prefab/1'
export const EDITOR_VERSION = '0.1.0'

export type TVec3Json = [number, number, number]
export type TVec4Json = [number, number, number, number]
/** 16 numbers, column-major (wgpu-matrix mat4 layout) */
export type TMatrixJson = number[]

export interface IGlbAssetJson {
    kind: 'glb'
    /** project-relative path (resolved against the loader's assetBase) */
    path: string
    /** baked into the GPU material params — applied to every material before upload */
    metallicFactor?: number
    roughnessFactor?: number
}

export interface ICubemapAssetJson {
    kind: 'cubemap'
    /** image extension without the dot */
    format: string
    /**
     * project-relative base path; face files are `${basePath}_{face}.${format}`
     * with faces px, nx, py, ny, pz, nz (TSkyboxBitmaps order)
     */
    basePath: string
}

/** an animation clip of a GLB asset (used by the `animator` component) */
export interface IClipAssetJson {
    kind: 'clip'
    asset: string
    name: string
}

export interface IScriptAssetJson {
    kind: 'script'
    /** project-relative TypeScript module path */
    path: string
}

export interface IAudioAssetJson {
    kind: 'audio'
    /** project-relative audio file path */
    path: string
}

export interface IImageAssetJson {
    kind: 'image'
    /** project-relative image path (png/jpg/webp) */
    path: string
}

export type TAssetJson =
    | IGlbAssetJson
    | ICubemapAssetJson
    | IClipAssetJson
    | IScriptAssetJson
    | IAudioAssetJson
    | IImageAssetJson

export type TSkyboxMode = 'color' | 'gradient' | 'cubemap'
export type TSkyboxFace = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz'
export type TSkyboxJson =
    | { mode: 'color'; color: TVec3Json }
    | { mode: 'gradient'; topColor: TVec3Json; bottomColor: TVec3Json }
    | { mode?: 'cubemap'; asset?: string }

export interface IEnvironmentJson {
    /** null/absent = the renderer's default skybox */
    skybox?: TSkyboxJson | null
    ambient?: { color: TVec3Json; intensity: number }
    exposure?: number
    antiAliasing?: 'fxaa' | 'none'
}

export interface IMaterialOverrideJson {
    baseColor: TVec3Json
    metallic: number
    roughness: number
}

export interface IModelComponentJson {
    type: 'model'
    /** id of a `glb` entry in `assets` */
    asset: string
    /** editable factors keyed by the glTF material id */
    materials?: Record<string, IMaterialOverrideJson>
}

export type TPrimitiveKind = 'cube' | 'sphere' | 'plane' | 'capsule'

/**
 * Procedural content mesh (unit scale, centered on the node origin — size
 * comes from the node transform); built by `runtime/primitives`
 */
export interface IPrimitiveComponentJson {
    type: 'primitive'
    kind: TPrimitiveKind
    material?: IMaterialOverrideJson
}

export interface IDirectionalLightComponentJson {
    type: 'directionalLight'
    color: TVec3Json
    intensity: number
    /** travel direction in the node frame (normalized on apply) */
    direction: TVec3Json
}

export interface IPointLightComponentJson {
    type: 'pointLight'
    color: TVec3Json
    intensity: number
    position: TVec3Json
    attenuationConstant: number
    attenuationLinear: number
    attenuationExponential: number
}

export interface ISpotLightComponentJson {
    type: 'spotLight'
    color: TVec3Json
    intensity: number
    position: TVec3Json
    direction: TVec3Json
    /** cone half-angle in degrees (the live property stores its cosine) */
    cutoff: number
    attenuationConstant: number
    attenuationLinear: number
    attenuationExponential: number
}

export interface ICameraComponentJson {
    type: 'camera'
    /** the runtime scene's `scene.camera`; ignored in edit mode */
    active: boolean
    /** vertical field of view in degrees */
    fov: number
    zNear: number
    zFar: number
}

export interface IRigidBodyComponentJson {
    type: 'rigidBody'
    bodyType: TBodyType
}

export type TColliderShapeJson =
    | { type: 'box'; halfExtents: TVec3Json }
    | { type: 'sphere'; radius: number }
    | { type: 'capsule'; halfHeight: number; radius: number }
    | { type: 'cylinder'; halfHeight: number; radius: number }
    | { type: 'convexHull'; points: number[] }
    | { type: 'trimesh'; vertices: number[]; indices: number[] }

export interface IColliderComponentJson {
    type: 'collider'
    shape: TColliderShapeJson
    offset: TVec3Json
    layers: { membership: number; filter: number }
    density?: number
}

export interface IAnimatorComponentJson {
    type: 'animator'
    /** clip name on the node's model animator, played on load */
    defaultClip?: string
    loop?: boolean
    speed?: number
    /** crossfade seconds */
    fade?: number
}

export interface ICharacterControllerComponentJson {
    type: 'characterController'
    offset?: number
    autostep?: { maxHeight: number; minWidth: number; includeDynamic?: boolean }
    maxSlopeClimbAngle?: number
    minSlopeSlideAngle?: number
    snapToGround?: number
    applyImpulsesToDynamicBodies?: boolean
}

/**
 * A decal's PBR channel set. Every field is optional: a channel with no image
 * asset is skipped entirely (the engine's channel mask), so a plain color decal
 * leaves the receiver's roughness/metallic untouched unless `affectsOrm`.
 */
export interface IDecalMaterialJson {
    /** ids of `image` entries in `assets` */
    baseColor?: string
    normal?: string
    metallicRoughness?: string
    emission?: string
    baseColorFactor?: TVec4Json
    emissiveFactor?: TVec3Json
    metallic?: number
    roughness?: number
    occlusion?: number
    normalScale?: number
    affectsOrm?: boolean
}

/** the texture slots of a decal material, i.e. the keys that hold asset ids */
export const DECAL_TEXTURE_CHANNELS = [
    'baseColor',
    'normal',
    'metallicRoughness',
    'emission',
] as const
export type TDecalTextureChannel = (typeof DECAL_TEXTURE_CHANNELS)[number]

/**
 * Projected material patch blended into the G-buffer of whatever its box
 * overlaps. Position/normal/size are LOCAL to the node (the collider
 * convention), so the decal rides along when the node moves; `roll` is degrees
 * like every other authored angle.
 */
export interface IDecalComponentJson {
    type: 'decal'
    material: IDecalMaterialJson
    position: TVec3Json
    /** projection axis — out of the receiving surface */
    normal: TVec3Json
    /** rotation about `normal`, degrees */
    roll: number
    /** full box extents: width, height, projection depth */
    size: TVec3Json
    opacity?: number
    /** seconds; absent = permanent */
    lifetime?: number
    fadeTime?: number
    priority?: number
    /** degrees */
    angleFade?: number
}

export interface IScriptComponentJson {
    type: 'script'
    /** stable id used by runtime save states */
    cid?: string
    asset: string
    enabled?: boolean
    properties?: Record<string, TScriptPropertyValue>
}

export interface IAudioListenerComponentJson {
    type: 'audioListener'
    enabled?: boolean
}

export interface IAudioSourceComponentJson {
    type: 'audioSource'
    /** optional id of an `audio` entry in `assets`; assignable in the inspector */
    asset?: string
    enabled?: boolean
    playOnAwake?: boolean
    spatial?: boolean
    loop?: boolean
    volume?: number
    muted?: boolean
    playbackRate?: number
    panningModel?: 'equalpower' | 'HRTF'
    distanceModel?: 'inverse' | 'linear' | 'exponential'
    refDistance?: number
    maxDistance?: number
    rolloffFactor?: number
    coneInnerAngle?: number
    coneOuterAngle?: number
    coneOuterGain?: number
}

export type TComponentJson =
    | IModelComponentJson
    | IPrimitiveComponentJson
    | IDirectionalLightComponentJson
    | IPointLightComponentJson
    | ISpotLightComponentJson
    | ICameraComponentJson
    | IRigidBodyComponentJson
    | IColliderComponentJson
    | IDecalComponentJson
    | IAnimatorComponentJson
    | ICharacterControllerComponentJson
    | IScriptComponentJson
    | IAudioListenerComponentJson
    | IAudioSourceComponentJson

export interface IDocumentNode {
    /** document-stable uuid (never reused; survives save/load) */
    id: string
    name: string
    /** document node id, or null = child of the scene root */
    parent: string | null
    transform: { matrix: TMatrixJson }
    components: TComponentJson[]
}

export interface ISceneDocument {
    format: string
    meta: { name: string; editorVersion: string }
    assets: Record<string, TAssetJson>
    environment: IEnvironmentJson
    nodes: IDocumentNode[]
}

export interface IPrefabDocument {
    format: typeof PREFAB_FORMAT
    meta: { name: string; editorVersion: string }
    root: string
    assets: Record<string, TAssetJson>
    nodes: IDocumentNode[]
}

export function normalizeSceneDocument(
    document: ISceneDocument
): ISceneDocument {
    if (document.format === SCENE_FORMAT) {
        return document
    }
    if (LEGACY_SCENE_FORMATS.includes(document.format)) {
        return { ...document, format: SCENE_FORMAT }
    }
    throw new Error(
        `wheezy editor: unsupported scene format '${document.format}' (expected '${SCENE_FORMAT}' or a supported legacy format)`
    )
}
