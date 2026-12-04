import { type IScene, Profiler } from '@wheezy/engine'
import { type ILightSourceV2 } from '@wheezy/engine/src/engine/core/lights/LightSourceV2'
import { LightGizmo } from './LightGizmo'
import { PhysicsGizmo } from './PhysicsGizmo'

/**
 * Debug-visualization gizmos for engine scenes, owned by the editor package
 * (the engine itself ships no gizmos — scenes start with empty
 * `gizmoSyncers`/`lightDisposers` and consumers opt in).
 *
 * `registerDefaultGizmos` reproduces the classic engine behavior: light and
 * collider markers gated by the Profiler HUD checkboxes, plus the light
 * disposer that releases gizmo parts when a light is destroyed (markers hang
 * under `scene.root`, OUTSIDE a destroyed object's subtree, so subtree
 * teardown does not cover them). The editor registers its own syncers
 * instead, gated on its View-menu toggles.
 */

export { LightGizmo } from './LightGizmo'
export { PhysicsGizmo, buildGizmoGeometry } from './PhysicsGizmo'
export { DecalGizmo } from './DecalGizmo'

export function registerDefaultGizmos(scene: IScene) {
    scene.gizmoSyncers.push(
        (s) => LightGizmo.sync(s, Profiler.enabled && Profiler.gizmosEnabled),
        (s) =>
            PhysicsGizmo.sync(
                s,
                Profiler.enabled && Profiler.colliderGizmosEnabled
            )
    )
    scene.lightDisposers.push((s: IScene, light: ILightSourceV2) =>
        LightGizmo.releaseLight(s, light)
    )
}
