import {
    AudioListener,
    AudioSource,
    Collider,
    GameObject,
    type IGameObject,
    type IScene,
    PerspectiveCamera,
    PhysicsLayer,
    RigidBody,
    Scene,
    ScriptComponent,
    SpotLight,
    type TSkyboxBitmaps,
    Transform,
    WheezyGLBLoader,
    renderer,
} from '@wheezy/engine'
import {
    AnimationDebugger,
    CharacterController,
    FPSController,
    registerDefaultGizmos,
} from '@wheezy/editor/runtime'
import { vec3, vec4 } from 'wgpu-matrix'
import { setupPhysicsCrates } from './PhysicsCrates'
import SpatialAudioController from './SpatialAudioController'

const WALL_SCALE = 6
// raw POSITION max.z, which the node rotation turns into world +Y
const WALL_HEIGHT = 2.158
const WALL_X = 5
const HELMET_POSITION = vec3.create(3, 0, 0)
const LIGHT_X = -4
// the colored spots ride a wider orbit, 90° apart from each other
const COLORED_ORBIT_RADIUS = 2.8
// the PBR diffuse term divides by π, so intensities need roughly π× the value
// that looked right under the old Phong shading
const SPOT_INTENSITY = 3
// wide enough that each lit pool on the wall is larger than the helmet's
// shadow, so shadow edges and the colored overlaps stay readable
const SPOT_CUTOFF_POOL = 40
// past the widest cone the shadow frustum can represent (~83°, see
// SPOT_MAX_CONE_HALF_ANGLE) — the toggle shows the cutoff being clamped, so
// the lit cone and its shadowed cone stay the same width

// --- skinned animation test subjects ---
// All three stand on the wall's lower half; scales/heights derive from the
// models' POSITION accessor bounds (Shrek is authored in centimeters).
const CHARACTER_BASE_Y = -3.2
// Shrek.glb — 226.67 tall, 112 joints, ~100 clips; geometry dips 0.47 below
// its origin, so the origin sits that much (scaled) above the base plane
const SHREK_SCALE = 1.8
const SHREK_POSITION = vec3.create(3, CHARACTER_BASE_Y, -3.5)
// BabyShrek.glb — 0.82 tall, 50 joints, one mixamo clip; small enough to sit
// in the helmet's column without reaching it (top ends ~1.2 above the base)
const BABY_SHREK_SCALE = 1
const BABY_SHREK_POSITION = vec3.create(0, CHARACTER_BASE_Y, 0)
// SkibidiToilet.glb — 2.58 tall, 5 joints, one clip; dips 0.04 below origin
const SKIBIDI_TOILET_SCALE = 2.4 / 2.58
const SKIBIDI_TOILET_POSITION = vec3.create(3, CHARACTER_BASE_Y, 3.5)

export class Demo1 extends Scene implements IScene {
    #controller: FPSController

    #testHook!: IGameObject
    #coloredSpots: SpotLight[] = []
    #orbitAngle = 0

    #flashLight!: SpotLight

    #player: IGameObject

    #flashlightOffset: IGameObject

    // #helmet!: IGameObject

    constructor() {
        super()
        registerDefaultGizmos(this)

        // first-person rig: the camera rides at the player's origin with an
        // identity local pose and inherits the player's orientation
        this.camera = new PerspectiveCamera({
            canvasHeight: renderer.context.canvas.height,
            canvasWidth: renderer.context.canvas.width,
        })

        this.#player = new GameObject()
        this.#flashlightOffset = new GameObject()
        new Transform(this.#flashlightOffset)

        new Transform(this.#player)
        // spawn just above the physics ground slab (top at y = -4, capsule
        // half-height 0.9) — the character controller settles it the rest of
        // the way down
        this.#player.transform.position = vec4.create(-8, 2, 0, 1)
        this.#flashlightOffset.transform.translate(vec3.create(0, -2, -2))

        console.log(this.#player.components)

        this.#player.pointAt(HELMET_POSITION)
        this.objectManager.addObject(this.#player, this.root)
        this.objectManager.addObject(this.#flashlightOffset, this.#player)
        this.objectManager.addObject(this.camera, this.#player)
        new AudioListener(this.camera, this.audio)

        this.#controller = new FPSController({
            gameObject: this.#player,
            canvas: renderer.context.canvas as HTMLCanvasElement,
        })
    }

    public override async init() {
        await super.init()

        // grounded FPS rig (root-body mode): the player GameObject gets a
        // kinematic capsule swept by the character controller — physics owns
        // the position (pose sync), the FPSController keeps writing mouse-look
        // rotation. DEBRIS is filtered out so the ghost crate never blocks or
        // gets shoved by the player. Created after super.init(): the physics
        // world must exist for the controller.
        new RigidBody(this.#player, this.physics, { type: 'kinematic' })
        new Collider(this.#player, this.physics, {
            shape: { type: 'capsule', halfHeight: 5, radius: 0.4 },
            layers: {
                membership: PhysicsLayer.PLAYER,
                filter: PhysicsLayer.ALL & ~PhysicsLayer.DEBRIS,
            },
        })
        this.#controller.character = new CharacterController(
            this.#player,
            this.physics,
            {
                autostep: { maxHeight: 0.45, minWidth: 0.2 },
                // snapToGround deliberately NOT enabled: combined with the
                // grounded frame's small downward push it sinks the character
                // ~0.003/frame (see .qwen/confirmed-issues.md)
                applyImpulsesToDynamicBodies: true,
            }
        )
        // dev-only hook for headless verification of the grounded controller
        ;(globalThis as Record<string, unknown>).__wheezyFPSDemo = {
            player: this.#player,
            controller: this.#controller,
            scene: this,
        }

        const modelData = await WheezyGLBLoader.loadFromUrl(
            'static/models/Wall.glb'
        )

        // const modelData1 = await WheezyGLBLoader.loadFromUrl(
        //     'static/models/DamagedHelmet.glb'
        // )

        const modelGO0 = await this.uploadModel({
            modelData: modelData,
        })

        // this.#helmet = await this.uploadModel({
        //     modelData: modelData1,
        // })

        this.#testHook = new GameObject()
        this.objectManager.addObject(this.#testHook, this.root)
        this.objectManager.reparentObject(modelGO0, this.#testHook)

        // this.#helmet.transform.translate(HELMET_POSITION)
        // this.#helmet.transform.rotateDegreesEuler({ x: 90, z: 90 })

        modelGO0.transform.rotateDegreesEuler({ y: -90 })
        modelGO0.transform.translate(
            vec3.create(WALL_X, (-WALL_HEIGHT * WALL_SCALE) / 3, 0)
        )
        modelGO0.transform.scale(
            vec3.create(WALL_SCALE, WALL_SCALE, WALL_SCALE)
        )

        await this.#setupSkinnedModels()

        // rigid-body sandbox: a static ground slab + a column of crates and
        // a sphere that fall and stack on it (physics steps after animation,
        // see .qwen/proposals/physics-plan.md)
        setupPhysicsCrates(this)

        this.#setupLights()
        await this.#setupSkyBox()
        await this.#setupAudio()
    }

    /**
     * Skinned-animation subjects: Shrek, BabyShrek and the SkibidiToilet —
     * playback (including the default clips) is owned entirely by the
     * AnimationDebugger panel. Placement follows the wall pattern:
     * rotate → translate → scale.
     */
    async #setupSkinnedModels() {
        const shrekData = await WheezyGLBLoader.loadFromUrl(
            'static/models/Shrek.glb'
        )
        const shrek = await this.uploadModel({ modelData: shrekData })
        shrek.name = 'Shrek'
        shrek.transform.rotateDegreesEuler({ y: 90 })
        shrek.transform.translate(SHREK_POSITION)
        shrek.transform.scale(
            vec3.create(SHREK_SCALE, SHREK_SCALE, SHREK_SCALE)
        )

        const babyShrekData = await WheezyGLBLoader.loadFromUrl(
            'static/models/BabyShrek.glb'
        )
        const babyShrek = await this.uploadModel({ modelData: babyShrekData })
        babyShrek.name = 'BabyShrek'
        babyShrek.transform.rotateDegreesEuler({ y: -90 })
        babyShrek.transform.translate(BABY_SHREK_POSITION)
        babyShrek.transform.scale(
            vec3.create(BABY_SHREK_SCALE, BABY_SHREK_SCALE, BABY_SHREK_SCALE)
        )

        const skibidiData = await WheezyGLBLoader.loadFromUrl(
            'static/models/SkibidiToilet.glb'
        )
        const skibidi = await this.uploadModel({ modelData: skibidiData })
        skibidi.name = 'SkibidiToilet'
        skibidi.transform.rotateDegreesEuler({ y: -90 })
        skibidi.transform.translate(SKIBIDI_TOILET_POSITION)
        skibidi.transform.scale(
            vec3.create(
                SKIBIDI_TOILET_SCALE,
                SKIBIDI_TOILET_SCALE,
                SKIBIDI_TOILET_SCALE
            )
        )

        // live playback controls; defaultClip starts each subject, and
        // entries without one would stay idle until a clip is picked
        new AnimationDebugger([
            { animator: shrek.animator!, defaultClip: 'm_Shrek_int_footTap2' },
            { animator: babyShrek.animator!, defaultClip: 'mixamo.com' },
            { animator: skibidi.animator!, defaultClip: 'Animation' },
        ])
    }

    async #setupAudio() {
        const [loopClip, pulseClip] = await Promise.all([
            this.audio.loadClip('static/audio/spatial-loop.wav'),
            this.audio.loadClip('static/audio/spatial-pulse.wav'),
        ])
        const emitter = new GameObject()
        emitter.name = 'Spatial Audio Emitter'
        new Transform(emitter)
        this.objectManager.addObject(emitter, this.root)

        const loop = new AudioSource(emitter, this.audio, {
            clip: loopClip,
            playOnAwake: true,
            loop: true,
            volume: 0.35,
            refDistance: 2,
            maxDistance: 40,
            rolloffFactor: 1.2,
        })
        const pulse = new AudioSource(emitter, this.audio, {
            clip: pulseClip,
            volume: 0.6,
            refDistance: 2,
            maxDistance: 40,
            rolloffFactor: 1.2,
        })
        new ScriptComponent(emitter, this.scripts, SpatialAudioController, {
            asset: 'SpatialAudioController',
        })
        ;(globalThis as Record<string, unknown>).__wheezyAudioDemo = {
            scene: this,
            emitter,
            loop,
            pulse,
        }
    }

    async #setupSkyBox() {
        const cubeMap = 'space'
        const format = 'png'
        const imgSrcs = [
            `static/cubemaps/${cubeMap}/posx.${format}`,
            `static/cubemaps/${cubeMap}/negx.${format}`,
            `static/cubemaps/${cubeMap}/posy.${format}`,
            `static/cubemaps/${cubeMap}/negy.${format}`,
            `static/cubemaps/${cubeMap}/posz.${format}`,
            `static/cubemaps/${cubeMap}/negz.${format}`,
        ]

        const promises = imgSrcs.map(async (source) => {
            const response = await fetch(source)
            return createImageBitmap(await response.blob())
        })
        const imageBitmaps = (await Promise.all(promises)) as TSkyboxBitmaps

        renderer.setSkyBoxTexture(imageBitmaps)
    }

    #setupLights() {
        const coloredSpots = [
            vec3.create(1, 0, 0), // red
            vec3.create(0, 1, 0), // green
            // vec3.create(0, 0, 1), // blue
            // vec3.create(1, 0.4, 0.9), // magenta
        ].map((color, index) => {
            const phase = index * Math.PI
            const spot = new SpotLight({
                parent: this.root,
                position: vec3.create(
                    LIGHT_X,
                    Math.cos(phase) * COLORED_ORBIT_RADIUS,
                    Math.sin(phase) * COLORED_ORBIT_RADIUS
                ),
                color,
                cutoff: SPOT_CUTOFF_POOL,
                intensity: SPOT_INTENSITY,
            })
            spot.pointAt(HELMET_POSITION)
            return spot
        })
        this.#coloredSpots = coloredSpots

        // head-lamp rig: the light's position/direction live in the player's
        // frame — the origin, pointing along the player's forward (−Z) — and
        // the renderer resolves them against the player's world matrix each
        // frame, so the cone turns with the FPSController
        this.#flashLight = new SpotLight({
            parent: this.#flashlightOffset,
            direction: vec3.create(0, 0, -1),
            color: vec3.create(0.9, 1, 0.9),
            cutoff: 15,
            intensity: 2,
        })

        this.spotLights.push(
            // ...this.#coloredSpots,
            this.#flashLight
        )
    }

    public override onRender(dt: number): void {
        this.#controller.update(dt)

        // this.#helmet.transform.rotateDegreesEuler({ z: 0.5 })
        // dt is frameDelta / 100, not seconds — the engine-wide contract
        this.#orbitAngle += dt * 0.05

        this.#coloredSpots.forEach((spot, index) => {
            const angle = this.#orbitAngle + index * Math.PI
            spot.position[1] = Math.cos(angle) * COLORED_ORBIT_RADIUS
            spot.position[2] = Math.sin(angle) * COLORED_ORBIT_RADIUS
            spot.pointAt(HELMET_POSITION)
        })
    }
}
