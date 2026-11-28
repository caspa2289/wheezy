import { vec3, type Mat4 } from 'wgpu-matrix'
import {
    EntityTypes,
    type IAudioSource,
    type IAudioSourceOptions,
    type IAudioSystem,
    type IPropertySchema,
    type TAudioDistanceModel,
    type TAudioEndedCallback,
    type TAudioPanningModel,
    type TAudioSourceState,
} from '../../types'
import { Component } from '../Component'

const nonNegative = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value)
        ? Math.max(0, value)
        : fallback
const positive = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value) && value > 0
        ? value
        : fallback
const angle = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value)
        ? Math.min(360, Math.max(0, value))
        : fallback
const unit = (value: number | undefined, fallback: number) =>
    value !== undefined && Number.isFinite(value)
        ? Math.min(1, Math.max(0, value))
        : fallback

export class AudioSource
    extends Component<EntityTypes.audioSource>
    implements IAudioSource
{
    readonly spatial: boolean

    #system: IAudioSystem
    #gain: GainNode
    #panner?: PannerNode
    #voice?: AudioBufferSourceNode
    #clip: AudioBuffer | null
    #state: TAudioSourceState = 'stopped'
    #offset = 0
    #voiceStartedAt = 0
    #voiceStartOffset = 0
    #voicePlaybackRate = 1
    #endedCallbacks = new Set<TAudioEndedCallback>()
    #direction = vec3.create(0, 0, -1)

    #enabled: boolean
    playOnAwake: boolean
    #loop: boolean
    #volume: number
    #muted: boolean
    #playbackRate: number
    #panningModel: TAudioPanningModel
    #distanceModel: TAudioDistanceModel
    #refDistance: number
    #maxDistance: number
    #rolloffFactor: number
    #coneInnerAngle: number
    #coneOuterAngle: number
    #coneOuterGain: number

    constructor(
        parent: IAudioSource['parent'],
        system: IAudioSystem,
        options: IAudioSourceOptions = {}
    ) {
        const spatial = options.spatial ?? true
        if (spatial && !parent.transform) {
            throw new Error(
                `Wheezy audio: spatial AudioSource on '${parent.name}' requires a Transform`
            )
        }
        super(parent, EntityTypes.audioSource)
        this.#system = system
        this.spatial = spatial
        this.#clip = options.clip ?? null
        this.#enabled = options.enabled ?? true
        this.playOnAwake = options.playOnAwake ?? false
        this.#loop = options.loop ?? false
        this.#volume = nonNegative(options.volume, 1)
        this.#muted = options.muted ?? false
        this.#playbackRate = positive(options.playbackRate, 1)
        this.#panningModel = options.panningModel ?? 'HRTF'
        this.#distanceModel = options.distanceModel ?? 'inverse'
        this.#refDistance = nonNegative(options.refDistance, 1)
        this.#maxDistance = positive(options.maxDistance, 10000)
        this.#rolloffFactor = nonNegative(options.rolloffFactor, 1)
        this.#coneInnerAngle = angle(options.coneInnerAngle, 360)
        this.#coneOuterAngle = angle(options.coneOuterAngle, 360)
        this.#coneOuterGain = unit(options.coneOuterGain, 0)

        this.#gain = system.context.createGain()
        this.#gain.gain.value = this.#muted ? 0 : this.#volume
        if (spatial) {
            this.#panner = system.context.createPanner()
            this.#gain.connect(this.#panner)
            this.#panner.connect(system.output)
            this.#applyPannerSettings()
        } else {
            this.#gain.connect(system.output)
        }

        system.registerSource(this)
        if (this.playOnAwake) {
            this.play()
        }
    }

    get clip() {
        return this.#clip
    }

    set clip(value: AudioBuffer | null) {
        if (this.#clip === value) {
            return
        }
        const resumePlayback =
            this.#state === 'playing' || this.#state === 'pending'
        this.stop()
        this.#clip = value
        if (resumePlayback) {
            this.play()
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

    get loop() {
        return this.#loop
    }

    set loop(value: boolean) {
        this.#loop = value
        if (this.#voice) {
            this.#voice.loop = value
        }
    }

    get volume() {
        return this.#volume
    }

    set volume(value: number) {
        this.#volume = nonNegative(value, this.#volume)
        this.#updateGain()
    }

    get muted() {
        return this.#muted
    }

    set muted(value: boolean) {
        this.#muted = value
        this.#updateGain()
    }

    get playbackRate() {
        return this.#playbackRate
    }

    set playbackRate(value: number) {
        const next = positive(value, this.#playbackRate)
        if (next === this.#playbackRate) {
            return
        }
        if (this.#voice) {
            const now = this.#system.context.currentTime
            this.#captureOffset()
            this.#playbackRate = next
            this.#voice.playbackRate.setValueAtTime(next, now)
            this.#voiceStartedAt = now
            this.#voiceStartOffset = this.#offset
            this.#voicePlaybackRate = next
        } else {
            this.#playbackRate = next
        }
    }

    get panningModel() {
        return this.#panningModel
    }

    set panningModel(value: TAudioPanningModel) {
        this.#panningModel = value
        if (this.#panner) {
            this.#panner.panningModel = value
        }
    }

    get distanceModel() {
        return this.#distanceModel
    }

    set distanceModel(value: TAudioDistanceModel) {
        this.#distanceModel = value
        if (this.#panner) {
            this.#panner.distanceModel = value
        }
    }

    get refDistance() {
        return this.#refDistance
    }

    set refDistance(value: number) {
        this.#refDistance = nonNegative(value, this.#refDistance)
        if (this.#panner) {
            this.#panner.refDistance = this.#refDistance
        }
    }

    get maxDistance() {
        return this.#maxDistance
    }

    set maxDistance(value: number) {
        this.#maxDistance = positive(value, this.#maxDistance)
        if (this.#panner) {
            this.#panner.maxDistance = this.#maxDistance
        }
    }

    get rolloffFactor() {
        return this.#rolloffFactor
    }

    set rolloffFactor(value: number) {
        this.#rolloffFactor = nonNegative(value, this.#rolloffFactor)
        if (this.#panner) {
            this.#panner.rolloffFactor = this.#rolloffFactor
        }
    }

    get coneInnerAngle() {
        return this.#coneInnerAngle
    }

    set coneInnerAngle(value: number) {
        this.#coneInnerAngle = angle(value, this.#coneInnerAngle)
        if (this.#panner) {
            this.#panner.coneInnerAngle = this.#coneInnerAngle
        }
    }

    get coneOuterAngle() {
        return this.#coneOuterAngle
    }

    set coneOuterAngle(value: number) {
        this.#coneOuterAngle = angle(value, this.#coneOuterAngle)
        if (this.#panner) {
            this.#panner.coneOuterAngle = this.#coneOuterAngle
        }
    }

    get coneOuterGain() {
        return this.#coneOuterGain
    }

    set coneOuterGain(value: number) {
        this.#coneOuterGain = unit(value, this.#coneOuterGain)
        if (this.#panner) {
            this.#panner.coneOuterGain = this.#coneOuterGain
        }
    }

    get state() {
        return this.#state
    }

    get isPlaying() {
        return this.#state === 'playing'
    }

    get currentTime() {
        if (this.#state !== 'playing') {
            return this.#offset
        }
        const elapsed = Math.max(
            0,
            this.#system.context.currentTime - this.#voiceStartedAt
        )
        return this.#normalizeOffset(
            this.#voiceStartOffset + elapsed * this.#voicePlaybackRate
        )
    }

    get duration() {
        return this.#clip?.duration ?? 0
    }

    play() {
        if (this.#state === 'playing' || this.#state === 'pending') {
            return
        }
        if (this.#state === 'stopped') {
            this.#offset = 0
        }
        this.#state = 'pending'
        this.#system.refreshPlayback()
    }

    pause() {
        if (this.#state === 'playing') {
            this.#captureOffset()
            this.#stopVoice()
            this.#state = 'paused'
        } else if (this.#state === 'pending') {
            this.#state = 'paused'
        }
    }

    stop() {
        const hadVoice = !!this.#voice
        this.#state = 'stopped'
        this.#offset = 0
        this.#stopVoice()
        if (hadVoice) {
            this.#emitEnded(false)
        }
    }

    onEnded(callback: TAudioEndedCallback) {
        this.#endedCallbacks.add(callback)
        return () => {
            this.#endedCallbacks.delete(callback)
        }
    }

    updateWorldPose(worldMatrix: Mat4) {
        if (!this.#panner) {
            return
        }
        const now = this.#system.context.currentTime
        this.#direction[0] = -worldMatrix[8]!
        this.#direction[1] = -worldMatrix[9]!
        this.#direction[2] = -worldMatrix[10]!
        if (vec3.dot(this.#direction, this.#direction) < 1e-12) {
            this.#direction[0] = 0
            this.#direction[1] = 0
            this.#direction[2] = -1
        } else {
            vec3.normalize(this.#direction, this.#direction)
        }

        if (this.#panner.positionX) {
            this.#panner.positionX.setValueAtTime(worldMatrix[12]!, now)
            this.#panner.positionY.setValueAtTime(worldMatrix[13]!, now)
            this.#panner.positionZ.setValueAtTime(worldMatrix[14]!, now)
            this.#panner.orientationX.setValueAtTime(this.#direction[0]!, now)
            this.#panner.orientationY.setValueAtTime(this.#direction[1]!, now)
            this.#panner.orientationZ.setValueAtTime(this.#direction[2]!, now)
        } else {
            this.#panner.setPosition(
                worldMatrix[12]!,
                worldMatrix[13]!,
                worldMatrix[14]!
            )
            this.#panner.setOrientation(
                this.#direction[0]!,
                this.#direction[1]!,
                this.#direction[2]!
            )
        }
    }

    refreshPlayback() {
        if (!this.#enabled || !this.#system.playbackAvailable) {
            if (this.#state === 'playing') {
                this.#captureOffset()
                this.#stopVoice()
                this.#state = 'pending'
            }
            return
        }
        if (this.#state !== 'pending' || !this.#clip) {
            return
        }
        this.#startVoice()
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
            {
                key: 'playOnAwake',
                label: 'Play On Awake',
                kind: 'boolean',
                get: () => this.playOnAwake,
                set: (value) => {
                    this.playOnAwake = Boolean(value)
                },
            },
            {
                key: 'spatial',
                label: 'Spatial',
                kind: 'boolean',
                get: () => this.spatial,
            },
            {
                key: 'loop',
                label: 'Loop',
                kind: 'boolean',
                get: () => this.loop,
                set: (value) => {
                    this.loop = Boolean(value)
                },
            },
            {
                key: 'volume',
                label: 'Volume',
                kind: 'number',
                min: 0,
                step: 0.05,
                get: () => this.volume,
                set: (value) => {
                    this.volume = Number(value)
                },
            },
            {
                key: 'muted',
                label: 'Muted',
                kind: 'boolean',
                get: () => this.muted,
                set: (value) => {
                    this.muted = Boolean(value)
                },
            },
            {
                key: 'playbackRate',
                label: 'Playback Rate',
                kind: 'number',
                min: 0.01,
                step: 0.05,
                get: () => this.playbackRate,
                set: (value) => {
                    this.playbackRate = Number(value)
                },
            },
            {
                key: 'panningModel',
                label: 'Panning Model',
                kind: 'select',
                options: ['HRTF', 'equalpower'],
                get: () => this.panningModel,
                set: (value) => {
                    this.panningModel = value as TAudioPanningModel
                },
            },
            {
                key: 'distanceModel',
                label: 'Distance Model',
                kind: 'select',
                options: ['inverse', 'linear', 'exponential'],
                get: () => this.distanceModel,
                set: (value) => {
                    this.distanceModel = value as TAudioDistanceModel
                },
            },
            ...this.#numberSchema('refDistance', 'Reference Distance', 0),
            ...this.#numberSchema('maxDistance', 'Max Distance', 0.01),
            ...this.#numberSchema('rolloffFactor', 'Rolloff Factor', 0),
            ...this.#numberSchema(
                'coneInnerAngle',
                'Cone Inner Angle (°)',
                0,
                360
            ),
            ...this.#numberSchema(
                'coneOuterAngle',
                'Cone Outer Angle (°)',
                0,
                360
            ),
            ...this.#numberSchema('coneOuterGain', 'Cone Outer Gain', 0, 1),
        ]
    }

    override destroy() {
        this.#state = 'stopped'
        this.#stopVoice()
        this.#system.unregisterSource(this)
        this.#gain.disconnect()
        this.#panner?.disconnect()
        this.#endedCallbacks.clear()
        super.destroy()
    }

    #startVoice() {
        const clip = this.#clip!
        if (!this.#loop && this.#offset >= clip.duration) {
            this.#offset = 0
        }
        const voice = this.#system.context.createBufferSource()
        voice.buffer = clip
        voice.loop = this.#loop
        voice.playbackRate.value = this.#playbackRate
        voice.connect(this.#gain)
        this.#voice = voice
        this.#voiceStartedAt = this.#system.context.currentTime
        this.#voiceStartOffset = this.#offset
        this.#voicePlaybackRate = this.#playbackRate
        this.#state = 'playing'
        voice.onended = () => {
            if (this.#voice !== voice) {
                return
            }
            voice.onended = null
            voice.disconnect()
            this.#voice = undefined
            if (this.#state === 'playing') {
                this.#state = 'stopped'
                this.#offset = 0
                this.#emitEnded(true)
            }
        }
        try {
            voice.start(0, this.#offset)
        } catch (error) {
            voice.onended = null
            voice.disconnect()
            this.#voice = undefined
            this.#state = 'pending'
            throw error
        }
    }

    #stopVoice() {
        const voice = this.#voice
        if (!voice) {
            return
        }
        this.#voice = undefined
        voice.onended = null
        try {
            voice.stop()
        } catch {
            // A voice that already ended is already stopped.
        }
        voice.disconnect()
    }

    #captureOffset() {
        if (this.#state === 'playing') {
            this.#offset = this.currentTime
        }
    }

    #normalizeOffset(value: number) {
        const duration = this.duration
        if (duration <= 0) {
            return 0
        }
        if (this.#loop) {
            return ((value % duration) + duration) % duration
        }
        return Math.min(duration, Math.max(0, value))
    }

    #updateGain() {
        this.#gain.gain.setTargetAtTime(
            this.#muted ? 0 : this.#volume,
            this.#system.context.currentTime,
            0.01
        )
    }

    #applyPannerSettings() {
        const panner = this.#panner!
        panner.panningModel = this.#panningModel
        panner.distanceModel = this.#distanceModel
        panner.refDistance = this.#refDistance
        panner.maxDistance = this.#maxDistance
        panner.rolloffFactor = this.#rolloffFactor
        panner.coneInnerAngle = this.#coneInnerAngle
        panner.coneOuterAngle = this.#coneOuterAngle
        panner.coneOuterGain = this.#coneOuterGain
    }

    #emitEnded(natural: boolean) {
        for (const callback of [...this.#endedCallbacks]) {
            try {
                callback(this, natural)
            } catch (error) {
                console.error('Wheezy audio: onEnded callback failed', error)
            }
        }
    }

    #numberSchema(
        key:
            | 'refDistance'
            | 'maxDistance'
            | 'rolloffFactor'
            | 'coneInnerAngle'
            | 'coneOuterAngle'
            | 'coneOuterGain',
        label: string,
        min: number,
        max?: number
    ): IPropertySchema[] {
        return [
            {
                key,
                label,
                kind: 'number',
                min,
                max,
                step: 0.05,
                get: () => this[key],
                set: (value) => {
                    this[key] = Number(value)
                },
            },
        ]
    }
}
