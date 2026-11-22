import { vec3 } from 'wgpu-matrix'
import {
    type IAnimationSystem,
    type IBufferStorage,
    EntityTypes,
    type IGameObject,
    type IImageStorage,
    type IMesh,
    type IObjectManager,
    type ISamplerStorage,
    type IScene,
    type ISceneProps,
    type ISceneUploadModelProps,
    type ISkin,
    type SceneNodeContent,
} from '../../types'
import { type ICamera } from '../../types/core/Camera'
import { BufferStorage } from '../BufferStorage'
import { ArcBallCamera } from '../cameras/ArcBallCamera'
import { isEngineReady, renderer } from '../globals'
import { ImageStorage } from '../ImageStorage'
import { LightGizmo } from '../lights/LightGizmo'
import { type ILightSourceV2 } from '../lights/LightSourceV2'
import { MaterialStorage } from '../MaterialStorage'
import { ModelUploader } from '../ModelUploader'
import { ObjectManager } from '../ObjectManager'
import { PhysicsGizmo } from '../physics/PhysicsGizmo'
import { Profiler } from '../Profiler'
import { SamplerStorage } from '../SamplerStorage'
import { TextureStorage } from '../TextureStorage'
import { GameObject } from '../GameObject'
import { MeshRenderDataStorage } from '../MeshRenderDataStorage'
import { type IDirectionalLight } from '../lights/DirectionalLightV2'
import { type IPointLight, type ISpotLight } from '../lights'
import { AnimationSystem } from '../animation'
import { PhysicsSystem } from '../physics'
import { type IPhysicsSystem } from '../../types'

// the default per-frame gizmo syncers every Scene registers: the engine's
// light and collider markers, gated by the profiler-HUD checkboxes (dev-only
// — the Profiler is disabled in production builds). Scenes may clear or
// extend `gizmoSyncers`; the renderer runs the list after light poses
// resolve and before the traversal.
const lightGizmoSyncer = (scene: IScene) =>
    LightGizmo.sync(scene, Profiler.enabled && Profiler.gizmosEnabled)
const colliderGizmoSyncer = (scene: IScene) =>
    PhysicsGizmo.sync(scene, Profiler.enabled && Profiler.colliderGizmosEnabled)

export class Scene implements IScene {
    #objectManager: IObjectManager = new ObjectManager()
    #bufferStorage: IBufferStorage = new BufferStorage()
    #imageStorage: IImageStorage = new ImageStorage()
    #samplerStorage: ISamplerStorage
    #textureStorage = new TextureStorage()
    #materialStorage = new MaterialStorage()
    #meshRenderDataStorage = new MeshRenderDataStorage()

    #camera!: ICamera

    #root: IGameObject

    directionalLights: IDirectionalLight[] = []
    pointLights: IPointLight[] = []
    spotLights: ISpotLight[] = []
    skins: ISkin[] = []
    readonly animations: IAnimationSystem = new AnimationSystem()
    readonly physics: IPhysicsSystem = new PhysicsSystem()
    /** per-frame gizmo hooks run by the renderer — see the module syncers above */
    gizmoSyncers: Array<(scene: IScene) => void> = [
        lightGizmoSyncer,
        colliderGizmoSyncer,
    ]

    constructor(props?: ISceneProps) {
        const { camera } = props ?? {}

        if (!isEngineReady()) {
            throw new Error(
                'Failed to initialize scene as no instance of Wheezy Engine is found'
            )
        }

        this.#samplerStorage = new SamplerStorage(renderer.device)

        this.#root = new GameObject()

        this.#objectManager.addObject(this.#root)

        this.camera =
            camera ??
            new ArcBallCamera({
                zFar: 1000,
                zNear: 0.1,
                canvasWidth: renderer.context.canvas.width,
                canvasHeight: renderer.context.canvas.height,
                position: vec3.create(0, 0, 5),
            })
    }

    public async init() {
        await this.imageStorage.createDefaults()
        // the objectManager lets physics resolve world poses for bodies
        // parented below non-identity transforms (skinned-model skeletons)
        await this.physics.init({ objectManager: this.#objectManager })
    }

    get objectManager() {
        return this.#objectManager
    }

    get root() {
        return this.#root
    }

    get textureStorage() {
        return this.#textureStorage
    }

    get meshRenderDataStorage() {
        return this.#meshRenderDataStorage
    }

    get materialStorage() {
        return this.#materialStorage
    }

    get bufferStorage() {
        return this.#bufferStorage
    }

    get imageStorage() {
        return this.#imageStorage
    }

    get samplerStorage() {
        return this.#samplerStorage
    }

    get camera() {
        return this.#camera
    }

    set camera(value) {
        this.#camera = value
    }

    public async uploadModel(
        props: ISceneUploadModelProps
    ): Promise<IGameObject> {
        return ModelUploader.uploadModel(
            props.modelData,
            this.#objectManager,
            this.#bufferStorage,
            this.#imageStorage,
            this.#samplerStorage,
            this.#materialStorage,
            this.#textureStorage,
            this.#root,
            renderer.device,
            this.skins,
            this.animations
        )
    }

    /**
     * Destroys a GameObject and its whole subtree: components are destroyed
     * in reverse registration order (unregistering from physics/animation
     * and releasing per-mesh GPU data), light gizmo parts and the scene
     * light arrays are swept for lights riding the destroyed objects, then
     * the scene-tree records are dropped. Objects not in the tree are torn
     * down as standalone (no tree removal).
     */
    public destroyGameObject(gameObject: IGameObject) {
        const subtree: IGameObject[] = []
        const position = this.#objectManager.getObjectPath(gameObject)
        if (position) {
            this.#collectSubtree(
                this.#objectManager.sceneTree.getNodeContentAt(position),
                subtree
            )
        }
        if (subtree.length === 0) {
            subtree.push(gameObject)
        }

        for (const go of subtree) {
            this.#destroyComponents(go)
        }

        const destroyed = new Set(subtree)
        const survives = (light: { parent: IGameObject }) =>
            !destroyed.has(light.parent)
        this.directionalLights = this.directionalLights.filter(survives)
        this.pointLights = this.pointLights.filter(survives)
        this.spotLights = this.spotLights.filter(survives)

        if (position) {
            this.#objectManager.destroyObject(gameObject)
        }
    }

    /**
     * Full scene teardown: destroys every object in the tree (the scene root
     * included), releases the scene's renderer-side GPU resources and
     * storages, and disposes the physics world and animation registry. The
     * scene must not be the active `engine.scene` while disposing — switch
     * scenes first (`engine.scene = undefined` kills the rAF chain).
     */
    public dispose() {
        for (const content of [
            ...this.#objectManager.sceneTree.nodes.values(),
        ]) {
            if (content.gameObject !== this.#root) {
                this.destroyGameObject(content.gameObject)
            }
        }

        // lights parented to the scene root itself, plus their gizmo parts
        const remainingLights: ILightSourceV2[] = [
            ...this.directionalLights,
            ...this.pointLights,
            ...this.spotLights,
        ]
        for (const light of remainingLights) {
            LightGizmo.releaseLight(this, light)
            light.destroy()
        }
        this.directionalLights.length = 0
        this.pointLights.length = 0
        this.spotLights.length = 0

        this.#destroyComponents(this.#root)
        if (this.#objectManager.getObjectPath(this.#root)) {
            this.#objectManager.destroyObject(this.#root)
        }

        // renderer-side GPU data (mesh entries, skinning palette runs), then
        // the CPU storages; the renderer's device-level caches (pipelines,
        // layouts, fixed targets) are shared and stay alive
        renderer.releaseScene(this)
        this.skins.length = 0
        this.physics.dispose()
        this.animations.dispose()
        this.bufferStorage.dispose()
        this.imageStorage.dispose()
        this.samplerStorage.dispose()
        this.textureStorage.dispose()
        this.materialStorage.dispose()
        this.meshRenderDataStorage.dispose()
    }

    #collectSubtree(node: SceneNodeContent | null, out: IGameObject[]) {
        if (!node) {
            return
        }
        out.push(node.gameObject)
        node.children?.forEach((child) => this.#collectSubtree(child, out))
    }

    #destroyComponents(go: IGameObject) {
        // reverse registration order: colliders go before the body they hang
        // off, transforms last — matching the construction order's inverse
        const components = [...go.components.values()]
        for (let i = components.length - 1; i >= 0; i--) {
            const component = components[i]!
            if (component.type === EntityTypes.mesh) {
                renderer.releaseMesh(component as IMesh, this)
            } else if (component.type === EntityTypes.light) {
                // gizmo parts hang under scene.root, outside this subtree
                LightGizmo.releaseLight(
                    this,
                    component as unknown as ILightSourceV2
                )
            }
            component.destroy()
        }
    }

    public onRender(_: number) {
        throw new Error(
            'onRender method should be redefined in extending class'
        )
    }
}
