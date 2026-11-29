import { SCENE_FORMAT, type ISceneDocument } from '../document/types'

export const PROJECT_FORMAT = 'wheezy-project/1'
export const PROJECT_FILE = 'project.wheezy.json'

export type TScenePersistencePolicy = 'reset' | 'snapshot' | 'suspend'

export interface IProjectSceneJson {
    id: string
    name: string
    path: string
    persistence?: TScenePersistencePolicy
}

export interface IProjectDocument {
    format: typeof PROJECT_FORMAT
    id: string
    startupScene: string
    scenes: IProjectSceneJson[]
}

const sceneId = (value: string): string =>
    value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'scene'

export function normalizeProjectDocument(
    document: IProjectDocument
): IProjectDocument {
    if (document.format !== PROJECT_FORMAT) {
        throw new Error(
            `Unsupported project format '${document.format}' (expected '${PROJECT_FORMAT}')`
        )
    }
    if (
        !document.id ||
        !Array.isArray(document.scenes) ||
        document.scenes.length === 0
    ) {
        throw new Error('A project must have an id and at least one scene')
    }
    const ids = new Set<string>()
    const scenes = document.scenes.map((scene) => {
        if (!scene.id || !scene.name || !scene.path) {
            throw new Error('Every scene needs an id, name and path')
        }
        if (ids.has(scene.id)) {
            throw new Error(`Project contains duplicate scene id '${scene.id}'`)
        }
        if (
            scene.path.startsWith('/') ||
            scene.path.split('/').includes('..')
        ) {
            throw new Error(`Scene '${scene.id}' has an invalid path`)
        }
        if (
            scene.persistence &&
            !['reset', 'snapshot', 'suspend'].includes(scene.persistence)
        ) {
            throw new Error(
                `Scene '${scene.id}' has an invalid persistence policy`
            )
        }
        ids.add(scene.id)
        return {
            id: scene.id,
            name: scene.name,
            path: scene.path.replaceAll('\\', '/'),
            persistence: scene.persistence ?? 'reset',
        }
    })
    if (!ids.has(document.startupScene)) {
        throw new Error(
            `Project startup scene '${document.startupScene}' does not exist`
        )
    }
    return {
        format: PROJECT_FORMAT,
        id: document.id,
        startupScene: document.startupScene,
        scenes,
    }
}

export function createSingleSceneProject(
    path: string,
    name = 'untitled'
): IProjectDocument {
    const id = sceneId(name)
    return {
        format: PROJECT_FORMAT,
        id,
        startupScene: id,
        scenes: [{ id, name, path, persistence: 'reset' }],
    }
}

export function createProjectSceneId(
    name: string,
    existing: Iterable<string> = []
) {
    const used = new Set(existing)
    const base = sceneId(name)
    let id = base
    let suffix = 2
    while (used.has(id)) id = `${base}-${suffix++}`
    return id
}

export function duplicateSceneDocument(
    source: ISceneDocument,
    name: string
): ISceneDocument {
    const document = structuredClone(source)
    document.format = SCENE_FORMAT
    document.meta = { ...document.meta, name }
    const nodeIds = new Map<string, string>()
    for (const node of document.nodes) {
        nodeIds.set(node.id, crypto.randomUUID())
    }
    for (const node of document.nodes) {
        node.id = nodeIds.get(node.id)!
        node.parent = node.parent ? (nodeIds.get(node.parent) ?? null) : null
        for (const component of node.components) {
            if (component.type !== 'script') continue
            component.cid = crypto.randomUUID()
            if (!component.properties) continue
            for (const [key, value] of Object.entries(component.properties)) {
                if (typeof value === 'string' && nodeIds.has(value)) {
                    component.properties[key] = nodeIds.get(value)!
                }
            }
        }
    }
    return document
}
