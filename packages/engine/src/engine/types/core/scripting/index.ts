import { type EntityTypes } from '../Entity'
import { type IComponent } from '../Component'
import { type IGameObject } from '../GameObject'
import { type IScene } from '../Scene'
import { type TVec3 } from './math'

export type TScriptPropertyKind =
    'number' | 'boolean' | 'string' | 'vec3' | 'select' | 'node'

export type TScriptPropertyValue = number | boolean | string | TVec3 | null

export interface IScriptPropertyDefinition {
    kind: TScriptPropertyKind
    default?: TScriptPropertyValue
    options?: string[]
    min?: number
    max?: number
    step?: number
}

export interface IScriptBehavior {
    gameObject: IGameObject
    scene: IScene
    onStart?: () => void
    onUpdate?: (dtSeconds: number) => void
    onSceneActivate?: (context: { data?: unknown; resumed: boolean }) => void
    onSceneDeactivate?: () => void
    saveState?: () => unknown
    loadState?: (state: unknown) => void
    onDestroy?: () => void
}

export interface IScriptDefinition {
    new (): object
    readonly properties?: Record<string, IScriptPropertyDefinition>
    readonly stateVersion?: number
    readonly migrateState?: (state: unknown, fromVersion: number) => unknown
}

export interface IScriptComponentOptions {
    asset?: string
    persistenceId?: string
    enabled?: boolean
    properties?: Record<string, TScriptPropertyValue>
    resolveNode?: (nodeId: string) => IGameObject | undefined
}

export interface IScriptComponent extends IComponent<EntityTypes.script> {
    readonly definition: IScriptDefinition
    readonly asset?: string
    readonly persistenceId?: string
    enabled: boolean
    readonly properties: Record<string, TScriptPropertyValue>
    readonly behavior?: IScriptBehavior
    resolveNode: (nodeId: string) => IGameObject | undefined
}

export interface IScriptSystem {
    enabled: boolean
    register: (component: IScriptComponent) => void
    unregister: (component: IScriptComponent) => void
    instanceOf: (component: IScriptComponent) => IScriptBehavior | undefined
    setState: (component: IScriptComponent, state: unknown) => void
    activate: (context: { data?: unknown; resumed: boolean }) => void
    deactivate: () => void
    update: (dt: number) => void
    dispose: () => void
}
