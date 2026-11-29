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
    onDestroy?: () => void
}

export interface IScriptDefinition {
    new (): object
    readonly properties?: Record<string, IScriptPropertyDefinition>
}

export interface IScriptComponentOptions {
    asset?: string
    enabled?: boolean
    properties?: Record<string, TScriptPropertyValue>
    resolveNode?: (nodeId: string) => IGameObject | undefined
}

export interface IScriptComponent extends IComponent<EntityTypes.script> {
    readonly definition: IScriptDefinition
    readonly asset?: string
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
    update: (dt: number) => void
    dispose: () => void
}
