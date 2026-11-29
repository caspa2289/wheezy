import { type IAnimationSystem, type IAnimator } from '../../../types'

/**
 * Scene-owned animation director. Animators register themselves while they
 * have contributing playback states, so idle animators cost nothing — the
 * per-frame work is one pass over the active set. `update` is called by the
 * engine right after `scene.onRender`, before rendering, so playback
 * tweaks made in the game loop land in the same frame.
 */
export class AnimationSystem implements IAnimationSystem {
    #active: IAnimator[] = []

    /**
     * Set false to freeze playback evaluation — `update` becomes a no-op
     * (playheads hold; nothing is written to Transforms). Editors use this
     * to keep animators from overwriting edited poses.
     */
    enabled = true

    register(animator: IAnimator) {
        if (this.#active.indexOf(animator) === -1) {
            this.#active.push(animator)
        }
    }

    unregister(animator: IAnimator) {
        const index = this.#active.indexOf(animator)
        if (index !== -1) {
            // swap-remove: order is irrelevant and this keeps the array dense
            const last = this.#active.pop()!
            if (index < this.#active.length) {
                this.#active[index] = last
            }
        }
    }

    update(dtSeconds: number) {
        if (!this.enabled) {
            return
        }
        const active = this.#active
        // backwards: an animator that finishes this frame unregisters itself
        // (swap-remove), which only touches slots already visited
        for (let i = active.length - 1; i >= 0; i--) {
            active[i]!.update(dtSeconds)
        }
    }

    /** scene teardown: drops every registered animator */
    dispose() {
        this.#active.length = 0
    }
}
