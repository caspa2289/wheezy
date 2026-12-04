import { vec3 } from 'wgpu-matrix'
import {
    type IAnimationSystem,
    type IAudioSystem,
    type IBufferStorage,
    EntityTypes,
    type IDecalSystem,
    type IGameObject,
    type IImageStorage,
    type IMesh,
    type IObjectManager,
    type ISamplerStorage,
    type IScene,
    type ISceneProps,
    type ISceneEnvironment,
    type ISceneUploadModelProps,
    type IScriptSystem,
    type ISkin,
    type SceneNodeContent,
} from '../../types'
import { type ICamera } from '../../types/core/Camera'
import { BufferStorage } from '../BufferStorage'
import { ArcBallCamera } from '../cameras/ArcBallCamera'
import { engine, isEngineReady, renderer } from '../globals'
import { ImageStorage } from '../ImageStorage'
import { type ILightSourceV2 } from '../lights/LightSourceV2'
import { MaterialStorage } from '../MaterialStorage'
import { ModelUploader } from '../ModelUploader'
import { ObjectManager } from '../ObjectManager'
import { SamplerStorage } from '../SamplerStorage'
import { TextureStorage } from '../TextureStorage'
import { GameObject } from '../GameObject'
import { MeshRenderDataStorage } from '../MeshRenderDataStorage'
import { type IDirectionalLight } from '../lights/DirectionalLightV2'
import { type IPointLight, type ISpotLight } from '../lights'
import { AnimationSystem } from '../animation'
import { PhysicsSystem } from '../physics'
import { DecalSystem } from '../Decal'
import { ScriptSystem } from '../scripting'
import { AudioSystem } from '../audio'
import { type IPhysicsSystem } from '../../types'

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
    readonly decals: IDecalSystem = new DecalSystem(this)
    readonly scripts: IScriptSystem = new ScriptSystem(this)
    readonly audio: IAudioSystem
    environment?: ISceneEnvironment
    /** per-frame gizmo hooks run by the renderer — empty by default; consumers opt in (e.g. the editor runtime's registerDefaultGizmos) */
    gizmoSyncers: Array<(scene: IScene) => void> = []
    /** hooks run when a light is destroyed, releasing outside-owned per-light parts (e.g. gizmo markers) */
    lightDisposers: Array<(scene: IScene, light: ILightSourceV2) => void> = []

    constructor(props?: ISceneProps) {
        const { camera } = props ?? {}

        if (!isEngineReady()) {
            throw new Error(
                'Failed to initialize scene as no instance of Wheezy Engine is found'
            )
        }

        this.audio = new AudioSystem(this, engine.audio)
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
     * and releasing per-mesh GPU data), the light disposers run for lights
     * riding the destroyed objects, the scene light arrays are swept, then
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

        // skins whose skeleton was destroyed must leave the palette and the
        // scene list — otherwise the skinning uploader keeps joint ids and
        // palette runs of dead objects (leak across delete/undo cycles)
        for (let i = this.skins.length - 1; i >= 0; i--) {
            const skin = this.skins[i]!
            if (skin.joints.some((joint) => destroyed.has(joint))) {
                renderer.releaseSkin(skin)
                this.skins.splice(i, 1)
            }
        }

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
     * storages, and disposes physics, animation, scripting and audio. The
     * scene must not be the active `engine.scene` while disposing — switch
     * scenes first. The frame scheduler may continue with no active scene.
     */
    public dispose() {
        for (const content of [
            ...this.#objectManager.sceneTree.nodes.values(),
        ]) {
            if (content.gameObject !== this.#root) {
                this.destroyGameObject(content.gameObject)
            }
        }

        // lights parented to the scene root itself, plus their outside-owned
        // parts (gizmo markers) via the registered light disposers
        const remainingLights: ILightSourceV2[] = [
            ...this.directionalLights,
            ...this.pointLights,
            ...this.spotLights,
        ]
        for (const light of remainingLights) {
            for (const disposer of this.lightDisposers) {
                disposer(this, light)
            }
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
        this.decals.dispose()
        this.animations.dispose()
        this.scripts.dispose()
        this.audio.dispose()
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
                // outside-owned light parts (e.g. gizmo markers) hang under
                // scene.root, OUTSIDE this subtree — the disposers release them
                const light = component as unknown as ILightSourceV2
                for (const disposer of this.lightDisposers) {
                    disposer(this, light)
                }
            }
            component.destroy()
        }
    }

    public activate(context: { data?: unknown; resumed: boolean }) {
        this.scripts.activate(context)
    }

    public deactivate() {
        this.scripts.deactivate()
    }

    public onRender(_: number) {
        throw new Error(
            'onRender method should be redefined in extending class'
        )
    }
}
