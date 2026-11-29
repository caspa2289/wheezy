import { type IAudioManager, type TAudioUnlockCallback } from '../../types'

export class AudioManager implements IAudioManager {
    #context?: AudioContext
    #clips = new Map<string, Promise<AudioBuffer>>()
    #unlockCallbacks = new Set<TAudioUnlockCallback>()
    #initialized = false

    get context() {
        if (!this.#context) {
            this.#context = new AudioContext({ latencyHint: 'interactive' })
            this.#context.addEventListener(
                'statechange',
                this.#handleStateChange
            )
        }
        return this.#context
    }

    get state(): AudioContextState | 'uninitialized' {
        return this.#context?.state ?? 'uninitialized'
    }

    init() {
        if (this.#initialized) {
            return
        }
        this.#initialized = true
        window.addEventListener('pointerdown', this.#handleGesture)
        window.addEventListener('keydown', this.#handleGesture)
    }

    async unlock() {
        const context = this.context
        if (context.state !== 'running') {
            await context.resume()
        }
        if (context.state === 'running') {
            this.#removeGestureListeners()
            this.#notifyUnlock()
        }
    }

    async loadClip(url: string) {
        const canonicalUrl = new URL(url, document.baseURI).href
        const cached = this.#clips.get(canonicalUrl)
        if (cached) {
            return cached
        }

        const loading = (async () => {
            const response = await fetch(canonicalUrl)
            if (!response.ok) {
                throw new Error(
                    `Wheezy audio: clip load failed (${response.status}): ${canonicalUrl}`
                )
            }
            const data = await response.arrayBuffer()
            return this.context.decodeAudioData(data)
        })()
        this.#clips.set(canonicalUrl, loading)

        try {
            return await loading
        } catch (error) {
            if (this.#clips.get(canonicalUrl) === loading) {
                this.#clips.delete(canonicalUrl)
            }
            throw error
        }
    }

    onUnlock(callback: TAudioUnlockCallback) {
        this.#unlockCallbacks.add(callback)
        return () => {
            this.#unlockCallbacks.delete(callback)
        }
    }

    #handleGesture = () => {
        if (!this.#context) {
            return
        }
        void this.unlock().catch((error) => {
            console.warn('Wheezy audio: AudioContext resume failed', error)
        })
    }

    #handleStateChange = () => {
        if (this.#context?.state === 'running') {
            this.#removeGestureListeners()
            this.#notifyUnlock()
        } else if (this.#context?.state === 'suspended') {
            this.init()
        }
    }

    #removeGestureListeners() {
        if (!this.#initialized) {
            return
        }
        window.removeEventListener('pointerdown', this.#handleGesture)
        window.removeEventListener('keydown', this.#handleGesture)
        this.#initialized = false
    }

    dispose() {
        this.#removeGestureListeners()
        this.#unlockCallbacks.clear()
        this.#clips.clear()
        if (this.#context) {
            this.#context.removeEventListener(
                'statechange',
                this.#handleStateChange
            )
            void this.#context.close()
            this.#context = undefined
        }
    }

    #notifyUnlock() {
        for (const callback of [...this.#unlockCallbacks]) {
            try {
                callback()
            } catch (error) {
                console.error('Wheezy audio: unlock callback failed', error)
            }
        }
    }
}
