import { type Mat4 } from 'wgpu-matrix'
import { type IComponent } from '../Component'
import { type EntityTypes } from '../Entity'

export type TAudioSourceState = 'stopped' | 'pending' | 'playing' | 'paused'
export type TAudioPanningModel = 'equalpower' | 'HRTF'
export type TAudioDistanceModel = 'inverse' | 'linear' | 'exponential'

export type TAudioEndedCallback = (
    source: IAudioSource,
    natural: boolean
) => void
export type TAudioUnlockCallback = () => void

export interface IAudioSourceOptions {
    clip?: AudioBuffer | null
    enabled?: boolean
    playOnAwake?: boolean
    spatial?: boolean
    loop?: boolean
    volume?: number
    muted?: boolean
    playbackRate?: number
    panningModel?: TAudioPanningModel
    distanceModel?: TAudioDistanceModel
    refDistance?: number
    maxDistance?: number
    rolloffFactor?: number
    coneInnerAngle?: number
    coneOuterAngle?: number
    coneOuterGain?: number
}

export interface IAudioListener extends IComponent<EntityTypes.audioListener> {
    enabled: boolean
    updateWorldPose: (worldMatrix: Mat4) => void
}

export interface IAudioSource extends IComponent<EntityTypes.audioSource> {
    readonly spatial: boolean
    clip: AudioBuffer | null
    enabled: boolean
    playOnAwake: boolean
    loop: boolean
    volume: number
    muted: boolean
    playbackRate: number
    panningModel: TAudioPanningModel
    distanceModel: TAudioDistanceModel
    refDistance: number
    maxDistance: number
    rolloffFactor: number
    coneInnerAngle: number
    coneOuterAngle: number
    coneOuterGain: number
    readonly state: TAudioSourceState
    readonly isPlaying: boolean
    readonly currentTime: number
    readonly duration: number
    play: () => void
    pause: () => void
    stop: () => void
    onEnded: (callback: TAudioEndedCallback) => () => void
    updateWorldPose: (worldMatrix: Mat4) => void
    refreshPlayback: () => void
}

export interface IAudioManager {
    readonly context: AudioContext
    readonly state: AudioContextState | 'uninitialized'
    init: () => void
    unlock: () => Promise<void>
    loadClip: (url: string) => Promise<AudioBuffer>
    onUnlock: (callback: TAudioUnlockCallback) => () => void
    dispose: () => void
}

export interface IAudioSystem {
    readonly context: AudioContext
    readonly output: GainNode
    readonly listener?: IAudioListener
    readonly sources: readonly IAudioSource[]
    readonly playbackAvailable: boolean
    enabled: boolean
    volume: number
    muted: boolean
    activate: () => void
    deactivate: () => void
    update: () => void
    refreshPlayback: () => void
    registerListener: (listener: IAudioListener) => void
    unregisterListener: (listener: IAudioListener) => void
    registerSource: (source: IAudioSource) => void
    unregisterSource: (source: IAudioSource) => void
    loadClip: (url: string) => Promise<AudioBuffer>
    unlock: () => Promise<void>
    dispose: () => void
}
