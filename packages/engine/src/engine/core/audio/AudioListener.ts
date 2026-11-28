import { vec3, type Mat4 } from 'wgpu-matrix'
import {
    EntityTypes,
    type IAudioListener,
    type IAudioSystem,
    type IPropertySchema,
} from '../../types'
import { Component } from '../Component'

export class AudioListener
    extends Component<EntityTypes.audioListener>
    implements IAudioListener
{
    #system: IAudioSystem
    #enabled: boolean
    #forward = vec3.create(0, 0, -1)
    #up = vec3.create(0, 1, 0)

    constructor(
        parent: IAudioListener['parent'],
        system: IAudioSystem,
        options?: { enabled?: boolean }
    ) {
        if (!parent.transform) {
            throw new Error(
                `Wheezy audio: AudioListener on '${parent.name}' requires a Transform`
            )
        }
        super(parent, EntityTypes.audioListener)
        this.#system = system
        this.#enabled = options?.enabled ?? true
        try {
            system.registerListener(this)
        } catch (error) {
            super.destroy()
            throw error
        }
    }

    get enabled() {
        return this.#enabled
    }

    set enabled(value: boolean) {
        if (this.#enabled === value) {
            return
        }
        this.#enabled = value
        this.#system.refreshPlayback()
    }

    updateWorldPose(worldMatrix: Mat4) {
        const listener = this.#system.context.listener
        const now = this.#system.context.currentTime
        const x = worldMatrix[12]!
        const y = worldMatrix[13]!
        const z = worldMatrix[14]!

        this.#forward[0] = -worldMatrix[8]!
        this.#forward[1] = -worldMatrix[9]!
        this.#forward[2] = -worldMatrix[10]!
        this.#up[0] = worldMatrix[4]!
        this.#up[1] = worldMatrix[5]!
        this.#up[2] = worldMatrix[6]!
        this.#orthonormalize()

        if (listener.positionX) {
            listener.positionX.setValueAtTime(x, now)
            listener.positionY.setValueAtTime(y, now)
            listener.positionZ.setValueAtTime(z, now)
            listener.forwardX.setValueAtTime(this.#forward[0]!, now)
            listener.forwardY.setValueAtTime(this.#forward[1]!, now)
            listener.forwardZ.setValueAtTime(this.#forward[2]!, now)
            listener.upX.setValueAtTime(this.#up[0]!, now)
            listener.upY.setValueAtTime(this.#up[1]!, now)
            listener.upZ.setValueAtTime(this.#up[2]!, now)
        } else {
            listener.setPosition(x, y, z)
            listener.setOrientation(
                this.#forward[0]!,
                this.#forward[1]!,
                this.#forward[2]!,
                this.#up[0]!,
                this.#up[1]!,
                this.#up[2]!
            )
        }
    }

    override describe(): IPropertySchema[] {
        return [
            {
                key: 'enabled',
                label: 'Enabled',
                kind: 'boolean',
                get: () => this.enabled,
                set: (value) => {
                    this.enabled = Boolean(value)
                },
            },
        ]
    }

    override destroy() {
        this.#system.unregisterListener(this)
        super.destroy()
    }

    #orthonormalize() {
        if (vec3.dot(this.#forward, this.#forward) < 1e-12) {
            this.#forward[0] = 0
            this.#forward[1] = 0
            this.#forward[2] = -1
        } else {
            vec3.normalize(this.#forward, this.#forward)
        }

        vec3.addScaled(
            this.#up,
            this.#forward,
            -vec3.dot(this.#up, this.#forward),
            this.#up
        )
        if (vec3.dot(this.#up, this.#up) < 1e-12) {
            this.#up[0] = Math.abs(this.#forward[1]!) > 0.99 ? 1 : 0
            this.#up[1] = Math.abs(this.#forward[1]!) > 0.99 ? 0 : 1
            this.#up[2] = 0
            vec3.addScaled(
                this.#up,
                this.#forward,
                -vec3.dot(this.#up, this.#forward),
                this.#up
            )
        }
        vec3.normalize(this.#up, this.#up)
    }
}
