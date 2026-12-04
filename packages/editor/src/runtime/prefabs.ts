import { type IGameObject, type IScene } from '@wheezy/engine'
import { type DocumentBindings } from './document/bindings'
import { serializeNodeTree } from './document/serialize'
import {
    EDITOR_VERSION,
    type IDocumentNode,
    type IPrefabDocument,
    type TAssetJson,
    type TComponentJson,
    PREFAB_FORMAT,
} from './document/types'

export interface IPreparedPrefab {
    rootId: string
    nodes: IDocumentNode[]
    assets: Array<[string, TAssetJson]>
    addedAssetIds: string[]
}

export function createPrefabDocument(
    scene: IScene,
    bindings: DocumentBindings,
    root: IGameObject,
    name: string
): IPrefabDocument {
    const nodes = serializeNodeTree(scene, bindings, root, null)
    const rootId = bindings.nodeId(root)
    if (nodes.length === 0 || nodes[0]?.id !== rootId) {
        throw new Error('Only authored scene nodes can be saved as prefabs')
    }
    const assets: Record<string, TAssetJson> = {}
    const collect = (assetId: string) => {
        if (assets[assetId]) {
            return
        }
        const asset = bindings.assets.get(assetId)
        if (!asset) {
            throw new Error(`Prefab references unknown asset '${assetId}'`)
        }
        assets[assetId] = structuredClone(asset)
        if (asset.kind === 'clip') {
            collect(asset.asset)
        }
    }
    for (const node of nodes) {
        for (const component of node.components) {
            if (
                (component.type === 'model' ||
                    component.type === 'script' ||
                    component.type === 'audioSource') &&
                component.asset
            ) {
                collect(component.asset)
            }
            // a decal references image assets per texture channel rather than
            // through a single `asset` field — the string-valued entries of its
            // material are exactly those channel refs
            if (component.type === 'decal') {
                for (const value of Object.values(component.material)) {
                    if (typeof value === 'string') {
                        collect(value)
                    }
                }
            }
        }
    }
    return {
        format: PREFAB_FORMAT,
        meta: { name, editorVersion: EDITOR_VERSION },
        root: rootId,
        assets,
        nodes,
    }
}

export function validatePrefab(document: IPrefabDocument): IPrefabDocument {
    if (document.format !== PREFAB_FORMAT) {
        throw new Error(
            `Unsupported prefab format '${document.format}' (expected '${PREFAB_FORMAT}')`
        )
    }
    if (!Array.isArray(document.nodes) || document.nodes.length === 0) {
        throw new Error('Prefab must contain a root node')
    }
    if (document.nodes[0]?.id !== document.root) {
        throw new Error('Prefab root must be the first node')
    }
    const ids = new Set<string>()
    for (const [index, node] of document.nodes.entries()) {
        if (!node.id || ids.has(node.id)) {
            throw new Error(`Prefab contains a duplicate or missing node id`)
        }
        ids.add(node.id)
        if (index === 0) {
            if (node.parent !== null) {
                throw new Error('Prefab root parent must be null')
            }
        } else if (!node.parent || !ids.has(node.parent)) {
            throw new Error(
                `Prefab node '${node.name}' must reference an earlier parent`
            )
        }
        if (
            !Array.isArray(node.transform?.matrix) ||
            node.transform.matrix.length !== 16
        ) {
            throw new Error(`Prefab node '${node.name}' has an invalid matrix`)
        }
    }
    for (const node of document.nodes) {
        for (const component of node.components) {
            if (
                (component.type === 'model' ||
                    component.type === 'script' ||
                    (component.type === 'audioSource' && component.asset)) &&
                !document.assets[component.asset!]
            ) {
                throw new Error(
                    `Prefab node '${node.name}' references missing asset '${component.asset}'`
                )
            }
            if (component.type === 'decal') {
                for (const value of Object.values(component.material)) {
                    if (typeof value === 'string' && !document.assets[value]) {
                        throw new Error(
                            `Prefab node '${node.name}' references missing decal image asset '${value}'`
                        )
                    }
                }
            }
        }
    }
    return document
}

export function preparePrefabInstance(
    prefab: IPrefabDocument,
    bindings: DocumentBindings,
    parentNodeId: string | null
): IPreparedPrefab {
    validatePrefab(prefab)
    const nodeIds = new Map<string, string>()
    for (const node of prefab.nodes) {
        nodeIds.set(node.id, crypto.randomUUID())
    }
    const assetIds = new Map<string, string>()
    const assets: Array<[string, TAssetJson]> = []
    const addedAssetIds: string[] = []
    for (const [sourceId, sourceAsset] of Object.entries(prefab.assets)) {
        let assetId = sourceId
        const existing = bindings.assets.get(assetId)
        if (
            existing &&
            JSON.stringify(existing) !== JSON.stringify(sourceAsset)
        ) {
            assetId = `${sourceId}-${crypto.randomUUID()}`
        }
        assetIds.set(sourceId, assetId)
        if (!bindings.assets.has(assetId)) {
            assets.push([assetId, structuredClone(sourceAsset)])
            addedAssetIds.push(assetId)
        }
    }
    const nodes = prefab.nodes.map((node, index) => ({
        id: nodeIds.get(node.id)!,
        name: node.name,
        parent: index === 0 ? parentNodeId : nodeIds.get(node.parent!)!,
        transform: { matrix: [...node.transform.matrix] },
        components: node.components.map((component) =>
            remapComponent(component, nodeIds, assetIds)
        ),
    }))
    return {
        rootId: nodeIds.get(prefab.root)!,
        nodes,
        assets,
        addedAssetIds,
    }
}

function remapComponent(
    component: TComponentJson,
    nodeIds: Map<string, string>,
    assetIds: Map<string, string>
): TComponentJson {
    const copy = structuredClone(component)
    if (
        (copy.type === 'model' ||
            copy.type === 'script' ||
            copy.type === 'audioSource') &&
        copy.asset
    ) {
        copy.asset = assetIds.get(copy.asset) ?? copy.asset
    }
    if (copy.type === 'script' && copy.properties) {
        for (const [key, value] of Object.entries(copy.properties)) {
            if (typeof value === 'string' && nodeIds.has(value)) {
                copy.properties[key] = nodeIds.get(value)!
            }
        }
    }
    return copy
}
