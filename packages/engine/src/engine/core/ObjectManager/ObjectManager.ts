import { type Mat4, mat4 } from 'wgpu-matrix'
import {
    type EntityID,
    type IGameObject,
    type IObjectManager,
    type ISceneTree,
    type SceneNode,
    type SceneNodeContent,
    type SceneTreePosition,
} from '../../types'
import { SceneTree } from '../SceneTree'

type ObjectPositions = Map<EntityID, SceneTreePosition | null>

export class ObjectManager implements IObjectManager {
    #objectPositions: ObjectPositions = new Map()
    #sceneTree: ISceneTree = new SceneTree()

    public get sceneTree() {
        return this.#sceneTree
    }

    #getObjectPosition(gameObject?: IGameObject | null) {
        return gameObject
            ? (this.#objectPositions.get(gameObject.id) ?? null)
            : null
    }

    public getObjectPath(gameObject: IGameObject): SceneTreePosition | null {
        return this.#objectPositions.get(gameObject.id) ?? null
    }

    /**
     * The object's world matrix: its scene-tree ancestors' transforms composed
     * with its own, written into `dst`. Objects not registered in the tree (or
     * with a stale path record) resolve to their own transform matrix — or
     * identity when they have no transform.
     */
    public resolveWorldMatrix(gameObject: IGameObject, dst: Mat4): Mat4 {
        const path = this.#objectPositions.get(gameObject.id)
        if (!path) {
            return this.#ownMatrix(gameObject, dst)
        }

        mat4.identity(dst)
        let siblings: SceneNode | null = this.#sceneTree.nodes
        for (const id of path) {
            const node: SceneNodeContent | undefined = siblings?.get(id)
            if (!node) {
                return this.#ownMatrix(gameObject, dst)
            }
            const transform = node.gameObject.transform
            if (transform) {
                mat4.mul(dst, transform.matrix, dst)
            }
            siblings = node.children
        }
        return dst
    }

    #ownMatrix(gameObject: IGameObject, dst: Mat4): Mat4 {
        const transform = gameObject.transform
        return transform ? mat4.copy(transform.matrix, dst) : mat4.identity(dst)
    }

    /**
     * The world matrix of the object's PARENT (ancestors only, the object's
     * own transform excluded) — the frame physics bodies parented under this
     * object simulate against. Identity for root-level or unregistered
     * objects.
     */
    public resolveParentWorldMatrix(gameObject: IGameObject, dst: Mat4): Mat4 {
        const path = this.#objectPositions.get(gameObject.id)
        if (!path || path.length <= 1) {
            return mat4.identity(dst)
        }

        mat4.identity(dst)
        let siblings: SceneNode | null = this.#sceneTree.nodes
        for (let i = 0; i < path.length - 1; i++) {
            const node: SceneNodeContent | undefined = siblings?.get(path[i]!)
            if (!node) {
                return mat4.identity(dst)
            }
            const transform = node.gameObject.transform
            if (transform) {
                mat4.mul(dst, transform.matrix, dst)
            }
            siblings = node.children
        }
        return dst
    }

    public addObject(child: IGameObject, target?: IGameObject) {
        const position = this.#sceneTree.addNodeAt(
            this.#getObjectPosition(target),
            {
                gameObject: child,
                children: new Map(),
            }
        )

        this.#objectPositions.set(child.id, position)
    }

    public reparentObject(child: IGameObject, target?: IGameObject) {
        const childPosition = this.#objectPositions.get(child.id)

        if (!childPosition) {
            throw new Error(`Position record not found for ${child.id}`)
        }

        const newPosition = this.#sceneTree.reparentNode(
            this.#getObjectPosition(target),
            childPosition
        )

        this.#objectPositions.set(child.id, newPosition)
        // the moved subtree keeps its relative structure, but every
        // descendant's recorded path now routes through the new parent —
        // rewrite them all, or their records go stale (resolveWorldMatrix
        // would silently fall back to local matrices and later
        // reparent/destroy calls on descendants would throw)
        this.#refreshDescendantPositions(newPosition)
    }

    #refreshDescendantPositions(position: SceneTreePosition) {
        const node = this.#sceneTree.getNodeContentAt(position)
        node?.children?.forEach((_content, childId) => {
            const childPosition = [...position, childId]
            this.#objectPositions.set(childId, childPosition)
            this.#refreshDescendantPositions(childPosition)
        })
    }

    public destroyObject(gameObject: IGameObject) {
        const childPosition = this.#objectPositions.get(gameObject.id)

        if (!childPosition) {
            throw new Error(`Position record not found for ${gameObject.id}`)
        }

        const idsToRemove = this.#sceneTree.removeNode(childPosition)

        idsToRemove.forEach((id) => {
            this.#objectPositions.delete(id)
        })
    }
}
