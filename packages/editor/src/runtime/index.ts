/**
 * Runtime half of `@wheezy/editor` — the library exported games (and the
 * demos) depend on: the scene-document model (`wheezy-scene/3`, with versions
 * 1 and 2 normalization) and prefab documents (`wheezy-prefab/1`) with their
 * serializer and loader, the gameplay components that live outside the
 * engine core (CharacterController façade, FPSController, AnimationDebugger)
 * and the debug-visualization gizmos (`registerDefaultGizmos`). Kept free of
 * editor DOM chrome so game bundles never ship UI.
 */
export { DocumentBindings, type IDecalAssetRefs } from './document/bindings'
export {
    applyComponent,
    decalMaterialToJson,
    resolveDecalMaterial,
    serializeComponents,
    type IApplyContext,
} from './document/components'
export {
    applyDocument,
    applySkybox,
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
    createPrefabDocument,
    preparePrefabInstance,
    validatePrefab,
    type IPreparedPrefab,
} from './prefabs'
export {
    createPrimitiveGeometry,
    createPrimitiveMesh,
    PRIMITIVE_KINDS,
} from './primitives'
export { loadScene, RuntimeScene } from './SceneLoader'
export {
    createDocumentSceneDefinition,
    registerDocumentScenes,
    type IDocumentSceneFactoryOptions,
} from './DocumentSceneManager'
export * from './project'
export {
    ScriptLibrary,
    scriptPropertyDefaults,
    type IScriptModule,
    type TScriptModuleLoader,
} from './scripting/ScriptLibrary'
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
    DecalGizmo,
    buildGizmoGeometry,
    registerDefaultGizmos,
} from './gizmos'
