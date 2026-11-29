import type { IScene } from '../Scene'

export type TScenePersistenceMode = 'reset' | 'snapshot' | 'suspend'
export type ISceneSnapshot = unknown

export interface ISceneActivationContext {
    data?: unknown
    resumed: boolean
}

export interface IScenePersistence {
    captureState: () => ISceneSnapshot
    restoreState: (state: ISceneSnapshot) => void | Promise<void>
}

export interface ISceneLoadContext {
    sceneId: string
    signal: AbortSignal
}

export interface ISceneDefinition {
    load: (context: ISceneLoadContext) => IScene | Promise<IScene>
    persistence?: TScenePersistenceMode
}

export interface ISceneManagerHost {
    readonly scene?: IScene
    setScene: (scene: IScene | undefined) => void
}

export interface ISceneChangeOptions {
    data?: unknown
    outgoing?: TScenePersistenceMode
}

export type TSceneManagerEvent =
    | 'load-start'
    | 'load-complete'
    | 'activated'
    | 'deactivated'
    | 'unloaded'
    | 'load-error'

export interface ISceneManagerEvent {
    sceneId: string
    scene?: IScene
    error?: unknown
}

export interface ISceneManagerSnapshot {
    activeSceneId: string
    scenes: Record<string, ISceneSnapshot>
}

export interface ISceneManager {
    readonly activeId?: string
    readonly active?: IScene
    register: (sceneId: string, definition: ISceneDefinition) => void
    unregister: (sceneId: string) => void
    preload: (sceneId: string) => Promise<IScene>
    change: (sceneId: string, options?: ISceneChangeOptions) => Promise<IScene>
    activate: (
        sceneId: string,
        options?: ISceneChangeOptions
    ) => Promise<IScene>
    unload: (sceneId: string) => Promise<void>
    clear: () => Promise<void>
    dispose: () => void
    captureState: () => ISceneManagerSnapshot
    restoreState: (
        state: ISceneManagerSnapshot,
        onCommit?: () => void
    ) => Promise<void>
    on: (
        event: TSceneManagerEvent,
        callback: (event: ISceneManagerEvent) => void
    ) => () => void
}
