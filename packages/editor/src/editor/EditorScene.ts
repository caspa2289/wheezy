import {
    GameObject,
    PerspectiveCamera,
    renderer,
    Scene,
    Transform,
} from '@wheezy/engine'
import { vec3 } from 'wgpu-matrix'
import { DocumentBindings } from '../runtime'
import { LightGizmo, PhysicsGizmo } from '../runtime/gizmos'
import { DecalGizmo } from '../runtime/gizmos/DecalGizmo'
import { CameraGizmo } from './gizmos/CameraGizmo'
import { AudioSourceGizmo } from './gizmos/AudioSourceGizmo'
import { EditorCameraRig } from './EditorCameraRig'
import { EditorGrid } from './gizmos/EditorGrid'

export const EDITOR_ROOT_NAME = '__editor'

/**
 * The scene being edited IS this live Scene (Godot-style): editor content and
 * editor-only helpers coexist in one tree. Everything editor-owned (camera
 * rig, grid, later gizmos and pick proxies) hangs under the `__editor`
 * subtree, which the document serializer skips by identity.
 *
 * Edit mode never simulates: `physics.enabled`/`animations.enabled` stay off
 * so authored poses are exactly what the user sees (the PLAY-mode runtime
 * scene, built from the serialized document, runs the real systems).
 */
export class EditorScene extends Scene {
    readonly editorRoot: GameObject
    readonly cameraRig: EditorCameraRig
    readonly grid: EditorGrid
    /** live-scene ↔ document bookkeeping (node ids, assets, settings) */
    readonly bindings = new DocumentBindings()
    /** edit-mode gizmo toggles (View-menu driven; independent of the Profiler) */
    showLightGizmos = true
    // off by default: every node's pick proxy has a collider, so enabled
    // collider gizmos blanket the scene in green boxes
    showColliderGizmos = false
    showCameraGizmos = true
    showAudioGizmos = true
    showDecalGizmos = true
    /** per-frame editor hook (transform-gizmo sync), set by EditorApp */
    onEditorFrame?: (dt: number) => void

    constructor(canvas: HTMLCanvasElement) {
        // built before super() — the active camera is a Scene constructor
        // prop; a comfortable default framing of the world origin
        const camera = new PerspectiveCamera({
            canvasWidth: renderer.context.canvas.width,
            canvasHeight: renderer.context.canvas.height,
            position: vec3.create(0, 3, 8),
            target: vec3.create(0, 0, 0),
            zNear: 0.05,
        })
        super({ camera })

        this.editorRoot = new GameObject()
        this.editorRoot.name = EDITOR_ROOT_NAME
        new Transform(this.editorRoot)
        this.objectManager.addObject(this.editorRoot)

        // the camera rides inside the editor subtree (identity ancestors, so
        // the renderer's tree-resolved world pose equals its local matrix)
        camera.name = 'EditorCamera'
        this.objectManager.addObject(camera, this.editorRoot)

        this.cameraRig = new EditorCameraRig(camera, canvas)
        this.grid = new EditorGrid(this)
        this.grid.attach(this.editorRoot)

        // editor-owned gizmo syncers (the Scene base registers none):
        // edit-mode gizmos follow the editor's own toggles, not the
        // play-mode-only Profiler flags
        this.gizmoSyncers = [
            (scene) => LightGizmo.sync(scene, this.showLightGizmos),
            (scene) => PhysicsGizmo.sync(scene, this.showColliderGizmos),
            (scene) => AudioSourceGizmo.sync(scene, this.showAudioGizmos),
            (scene) => DecalGizmo.sync(scene, this.showDecalGizmos),
            (scene) =>
                CameraGizmo.sync(
                    scene,
                    this.showCameraGizmos,
                    this.documentCameras()
                ),
        ]
        // release light gizmo parts when a light is destroyed — the markers
        // hang under scene.root, OUTSIDE the destroyed object's subtree
        this.lightDisposers.push((scene, light) =>
            LightGizmo.releaseLight(scene, light)
        )

        this.physics.enabled = false
        this.animations.enabled = false
        this.scripts.enabled = false
        this.audio.enabled = false
        // authored decals must not expire while being edited
        this.decals.enabled = false
    }

    override onRender(dt: number) {
        this.cameraRig.update(dt)
        this.onEditorFrame?.(dt)
    }

    /** the document's camera nodes (the editor viewport camera is excluded) */
    documentCameras(): PerspectiveCamera[] {
        const cameras: PerspectiveCamera[] = []
        for (const [, gameObject] of this.bindings.nodeEntries()) {
            if (
                gameObject instanceof PerspectiveCamera &&
                gameObject !== this.camera
            ) {
                cameras.push(gameObject)
            }
        }
        return cameras
    }
}
