import { type IModelPreloadData } from '../..'
import { type IPointLight, type ISpotLight } from '../../../core'
import { type IDirectionalLight } from '../../../core/lights/DirectionalLightV2'
import { type ILightSourceV2 } from '../../../core/lights/LightSourceV2'
import { type IBufferStorage } from '../BufferStorage'
import { type ICamera } from '../Camera'
import { type IGameObject } from '../GameObject'
import { type IImageStorage } from '../ImageStorage'
import { type IMaterialStorage } from '../MaterialStorage'
import { type IMeshRenderDataStorage } from '../MeshRenderDataStorage'
import { type IObjectManager } from '../ObjectManager'
import { type ISamplerStorage } from '../SamplerStorage'
import { type ITextureStorage } from '../TextureStorage'
import { type IAnimationSystem } from '../animation'
import { type IPhysicsSystem } from '../physics'
import { type IDecalSystem } from '../Decal'
import { type IScriptSystem } from '../scripting'
import { type IAudioSystem } from '../audio'
import type { Vec3 } from 'wgpu-matrix'
import type { TAntiAliasing, TSkyboxBitmaps } from '../Renderer'
import type {
    ISceneActivationContext,
    IScenePersistence,
} from '../SceneManager'
import { type ISkin } from '../Mesh'

export interface ISceneUploadModelProps {
    modelData: IModelPreloadData
}

export interface ISceneEnvironment {
    ambientColor?: Vec3
    ambientIntensity?: number
    exposure?: number
    antiAliasing?: TAntiAliasing
    /** null selects the renderer default; undefined leaves it unchanged */
    skyboxBitmaps?: TSkyboxBitmaps | null
}

export interface IScene {
    camera: ICamera
    objectManager: IObjectManager
    bufferStorage: IBufferStorage
    imageStorage: IImageStorage
    samplerStorage: ISamplerStorage
    textureStorage: ITextureStorage
    materialStorage: IMaterialStorage
    meshRenderDataStorage: IMeshRenderDataStorage
    root: IGameObject
    directionalLights: IDirectionalLight[]
    pointLights: IPointLight[]
    spotLights: ISpotLight[]
    /** every skin uploaded into this scene — read by the renderer's skinning uploader */
    skins: ISkin[]
    /** animation playback director — updated once per frame before the traversal */
    animations: IAnimationSystem
    /** rigid-body physics director — stepped once per frame after the animations */
    physics: IPhysicsSystem
    /** deferred decals attached to this scene's objects */
    decals: IDecalSystem
    /** attached gameplay scripts — updated before animation and physics */
    scripts: IScriptSystem
    /** spatial audio director — synchronized after animation and physics */
    audio: IAudioSystem
    environment?: ISceneEnvironment
    readonly persistence?: IScenePersistence
    activate?: (context: ISceneActivationContext) => void
    deactivate?: () => void
    /**
     * Per-frame gizmo sync hooks, run by the renderer after light world poses
     * resolve and before the traversal (attach/detach/re-pose takes effect
     * the same frame). The `Scene` base registers nothing — consumers opt in
     * (the editor runtime's `registerDefaultGizmos` adds the profiler-gated
     * light/collider markers; scenes may push their own or clear the list).
     */
    gizmoSyncers: Array<(scene: IScene) => void>
    /**
     * Hooks run when a light is destroyed (`destroyGameObject` / `dispose`)
     * so outside-owned per-light parts hanging OUTSIDE the destroyed subtree
     * (e.g. gizmo markers under `scene.root`) get released. The base
     * registers nothing; `registerDefaultGizmos` adds the light-gizmo
     * release.
     */
    lightDisposers: Array<(scene: IScene, light: ILightSourceV2) => void>

    init: () => Promise<void>
    uploadModel: (props: ISceneUploadModelProps) => Promise<IGameObject>
    onRender: (dt: number) => void
    /**
     * destroys a GameObject and its whole subtree: every component's
     * `destroy()` (reverse registration order — physics/animation
     * unregistration, GPU mesh data release), then the scene-tree records
     */
    destroyGameObject: (gameObject: IGameObject) => void
    /**
     * full scene teardown: destroys every GameObject, releases the scene's
     * GPU/storage resources (mesh buffers, textures, bitmaps, skinning
     * slots) and disposes physics, animation, scripting and audio. The
     * scene must not be the active `engine.scene` while disposing.
     */
    dispose: () => void
}

export interface ISceneProps {
    camera?: ICamera
}
