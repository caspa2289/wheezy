/**
 * Runtime half of `@wheezy/editor` — the library exported games (and the
 * demos) depend on: the scene-document model (`wheezy-scene/1`) with its
 * serializer and loader, the gameplay components that live outside the
 * engine core (CharacterController façade, FPSController, AnimationDebugger)
 * and the debug-visualization gizmos (`registerDefaultGizmos`). Kept free of
 * editor DOM chrome so game bundles never ship UI.
 */
export { DocumentBindings } from './document/bindings'
export {
    applyComponent,
    serializeComponents,
    type IApplyContext,
} from './document/components'
export {
    applyDocument,
    instantiateNode,
    type IApplyOptions,
} from './document/apply'
export {
    serializeNodeTree,
    serializeScene,
    type ISerializeOptions,
} from './document/serialize'
export * from './document/types'
export {
    createPrimitiveGeometry,
    createPrimitiveMesh,
    PRIMITIVE_KINDS,
} from './primitives'
export { loadScene, RuntimeScene } from './SceneLoader'
export { CharacterController } from './gameplay/CharacterController'
export {
    FPSController,
    type FPSControllerProps,
} from './gameplay/FPSController'
export {
    AnimationDebugger,
    type IAnimationDebuggerEntry,
} from './gameplay/AnimationDebugger'
export {
    LightGizmo,
    PhysicsGizmo,
    buildGizmoGeometry,
    registerDefaultGizmos,
} from './gizmos'
