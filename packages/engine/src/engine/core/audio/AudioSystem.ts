import { mat4 } from 'wgpu-matrix'
import {
    type IAudioListener,
    type IAudioManager,
    type IAudioSource,
    type IAudioSystem,
    type IScene,
} from '../../types'

export class AudioSystem implements IAudioSystem {
    #enabled = true

    #scene: IScene
    #manager: IAudioManager
    #sources: IAudioSource[] = []
    #listener?: IAudioListener
    #output?: GainNode
    #worldMatrix = mat4.create()
    #active = false
    #volume = 1
    #muted = false
    #disposed = false
    #warnedNoListener = false
    #unsubscribeUnlock: () => void

    constructor(scene: IScene, manager: IAudioManager) {
        this.#scene = scene
        this.#manager = manager
        this.#unsubscribeUnlock = manager.onUnlock(() => this.refreshPlayback())
    }

    get context() {
        return this.#manager.context
    }

    get output() {
        if (!this.#output) {
            this.#output = this.context.createGain()
            this.#output.connect(this.context.destination)
            this.#updateOutput()
        }
        return this.#output
    }

    get listener() {
        return this.#listener
    }

    get sources(): readonly IAudioSource[] {
        return this.#sources
    }

    get playbackAvailable() {
        return (
            !this.#disposed &&
            this.#active &&
            this.enabled &&
            !!this.#listener?.enabled &&
            this.#manager.state === 'running'
        )
    }

    get enabled() {
        return this.#enabled
    }

    set enabled(value: boolean) {
        if (this.#enabled === value) {
            return
        }
        this.#enabled = value
        this.refreshPlayback()
    }

    get volume() {
        return this.#volume
    }

    set volume(value: number) {
        this.#volume = Number.isFinite(value) ? Math.max(0, value) : 1
        this.#updateOutput()
    }

    get muted() {
        return this.#muted
    }

    set muted(value: boolean) {
        this.#muted = value
        this.#updateOutput()
    }

    activate() {
        if (this.#disposed || this.#active) {
            return
        }
        this.#active = true
        this.refreshPlayback()
    }

    deactivate() {
        if (this.#disposed || !this.#active) {
            return
        }
        this.#active = false
        this.refreshPlayback()
    }

    update() {
        if (
            this.#disposed ||
            !this.#active ||
            !this.#enabled ||
            !this.#listener?.enabled
        ) {
            return
        }
        this.#listener.updateWorldPose(
            this.#scene.objectManager.resolveWorldMatrix(
                this.#listener.parent,
                this.#worldMatrix
            )
        )
        for (const source of this.#sources) {
            if (!source.spatial || source.state !== 'playing') {
                continue
            }
            source.updateWorldPose(
                this.#scene.objectManager.resolveWorldMatrix(
                    source.parent,
                    this.#worldMatrix
                )
            )
        }
    }

    refreshPlayback() {
        if (this.#disposed) {
            return
        }
        this.#updateOutput()
        if (this.playbackAvailable) {
            this.update()
        }
        for (const source of [...this.#sources]) {
            source.refreshPlayback()
        }
        if (
            !this.#listener &&
            !this.#warnedNoListener &&
            this.#sources.some((source) => source.state === 'pending')
        ) {
            this.#warnedNoListener = true
            console.warn(
                'Wheezy audio: playback is waiting for an enabled AudioListener in the active scene'
            )
        }
    }

    registerListener(listener: IAudioListener) {
        if (this.#listener && this.#listener !== listener) {
            throw new Error(
                `Wheezy audio: scene already has an AudioListener on '${this.#listener.parent.name}'`
            )
        }
        this.#listener = listener
        this.#warnedNoListener = false
        this.refreshPlayback()
    }

    unregisterListener(listener: IAudioListener) {
        if (this.#listener !== listener) {
            return
        }
        this.#listener = undefined
        this.refreshPlayback()
    }

    registerSource(source: IAudioSource) {
        if (!this.#sources.includes(source)) {
            this.#sources.push(source)
        }
    }

    unregisterSource(source: IAudioSource) {
        const index = this.#sources.indexOf(source)
        if (index !== -1) {
            this.#sources.splice(index, 1)
        }
    }

    loadClip(url: string) {
        return this.#manager.loadClip(url)
    }

    unlock() {
        return this.#manager.unlock()
    }

    dispose() {
        if (this.#disposed) {
            return
        }
        this.#disposed = true
        this.#active = false
        this.#unsubscribeUnlock()
        this.#listener?.destroy()
        for (const source of [...this.#sources]) {
            source.destroy()
        }
        this.#sources.length = 0
        this.#listener = undefined
        if (this.#output) {
            this.#output.disconnect()
            this.#output = undefined
        }
    }

    #updateOutput() {
        if (!this.#output) {
            return
        }
        const audible =
            this.#active &&
            this.enabled &&
            !!this.#listener?.enabled &&
            !this.#muted
        this.#output.gain.setTargetAtTime(
            audible ? this.#volume : 0,
            this.context.currentTime,
            0.01
        )
    }
}
