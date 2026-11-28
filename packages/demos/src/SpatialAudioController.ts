import {
    EntityTypes,
    type IAudioSource,
    type IGameObject,
    type IScene,
} from '@wheezy/engine'
import { vec3 } from 'wgpu-matrix'

export default class SpatialAudioController {
    static properties = {
        orbitSpeed: {
            kind: 'number' as const,
            default: 0.6,
            min: 0,
            max: 3,
            step: 0.1,
        },
    }

    gameObject!: IGameObject
    scene!: IScene
    orbitSpeed = 0.6

    #loop?: IAudioSource
    #pulse?: IAudioSource
    #elapsed = 0
    #pulseCountdown = 1
    #position = vec3.create()

    onStart() {
        const sources = this.gameObject.getComponents(EntityTypes.audioSource)
        this.#loop = sources[0]
        this.#pulse = sources[1]
    }

    onUpdate(dt: number) {
        const seconds = dt * 0.1
        this.#elapsed += seconds * this.orbitSpeed
        this.#position[0] = Math.cos(this.#elapsed) * 5
        this.#position[1] = -1
        this.#position[2] = Math.sin(this.#elapsed) * 5
        this.gameObject.transform.translate(this.#position)

        this.#pulseCountdown -= seconds
        if (this.#pulseCountdown <= 0) {
            this.#pulse?.stop()
            this.#pulse?.play()
            this.#pulseCountdown = 3
        }
    }
}
