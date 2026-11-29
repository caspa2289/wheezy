import type {
    IModelPreloadData,
    ISceneDefinition,
    ISceneManager,
} from '@wheezy/engine'
import { loadScene } from './SceneLoader'
import { normalizeSceneDocument, type ISceneDocument } from './document/types'
import type { IProjectSceneJson } from './project/types'
import type { ScriptLibrary } from './scripting/ScriptLibrary'

export interface IDocumentSceneFactoryOptions {
    assetBase?: string
    glbCache?: Map<string, IModelPreloadData>
    scriptLibrary?: ScriptLibrary
    document?: (sceneId: string) => ISceneDocument | undefined
}

export function createDocumentSceneDefinition(
    entry: IProjectSceneJson,
    options?: IDocumentSceneFactoryOptions
): ISceneDefinition {
    const assetBase = options?.assetBase ?? '/project/'
    return {
        persistence: entry.persistence,
        load: async ({ signal }) => {
            let document = options?.document?.(entry.id)
            if (!document) {
                const response = await fetch(`${assetBase}${entry.path}`, {
                    signal,
                })
                if (!response.ok) {
                    throw new Error(
                        `Scene '${entry.id}' load failed (HTTP ${response.status})`
                    )
                }
                document = (await response.json()) as ISceneDocument
            }
            return loadScene(normalizeSceneDocument(document), {
                assetBase,
                glbCache: options?.glbCache,
                scriptLibrary: options?.scriptLibrary,
            })
        },
    }
}

export function registerDocumentScenes(
    manager: ISceneManager,
    scenes: IProjectSceneJson[],
    options?: IDocumentSceneFactoryOptions
) {
    for (const scene of scenes) {
        manager.register(
            scene.id,
            createDocumentSceneDefinition(scene, options)
        )
    }
}
