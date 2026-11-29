import { type Mat4, mat4 } from 'wgpu-matrix'
import {
    type EntityID,
    type IGameObject,
    type IObjectManager,
    type ISceneTree,
    type SceneTreePosition,
} from '../../types'
import { SceneTree } from '../SceneTree'

interface WorldRecord {
    matrix: Mat4
    generation: number
}

export class ObjectManager implements IObjectManager {
    #sceneTree: ISceneTree = new SceneTree()
    #parents = new Map<EntityID, IGameObject | undefined>()
    #world = new Map<EntityID, WorldRecord>()
    #generation = 0

    public get sceneTree() {
        return this.#sceneTree
    }

    public beginFrame() {
        this.#generation++
    }

    #invalidateWorld() {
        this.#generation++
    }

    #pathOf(gameObject?: IGameObject | null): SceneTreePosition | null {
        if (!gameObject) {
            return null
        }
        if (!this.#parents.has(gameObject.id)) {
            throw new Error(`${gameObject.id} does not belong to this scene`)
        }
        const path: SceneTreePosition = []
        let current: IGameObject | undefined = gameObject
        while (current) {
            path.unshift(current.id)
            current = this.#parents.get(current.id)
        }
        return path
    }

    public getObjectPath(gameObject: IGameObject): SceneTreePosition | null {
        return this.#parents.has(gameObject.id)
            ? this.#pathOf(gameObject)
            : null
    }

    public resolveWorldMatrix(gameObject: IGameObject, dst: Mat4): Mat4 {
        if (!this.#parents.has(gameObject.id)) {
            return this.#ownMatrix(gameObject, dst)
        }
        const cached = this.#world.get(gameObject.id)
        if (cached?.generation === this.#generation) {
            return mat4.copy(cached.matrix, dst)
        }

        const parent = this.#parents.get(gameObject.id)
        if (parent) {
            this.resolveWorldMatrix(parent, dst)
            if (gameObject.transform) {
                mat4.mul(dst, gameObject.transform.matrix, dst)
            }
        } else {
            this.#ownMatrix(gameObject, dst)
        }
        let record = cached
        if (!record) {
            record = { matrix: mat4.create(), generation: this.#generation }
            this.#world.set(gameObject.id, record)
        }
        record.generation = this.#generation
        mat4.copy(dst, record.matrix)
        return dst
    }

    #ownMatrix(gameObject: IGameObject, dst: Mat4): Mat4 {
        const transform = gameObject.transform
        return transform ? mat4.copy(transform.matrix, dst) : mat4.identity(dst)
    }

    public resolveParentWorldMatrix(gameObject: IGameObject, dst: Mat4): Mat4 {
        const parent = this.#parents.get(gameObject.id)
        return parent
            ? this.resolveWorldMatrix(parent, dst)
            : mat4.identity(dst)
    }

    public addObject(child: IGameObject, target?: IGameObject) {
        if (this.#parents.has(child.id)) {
            throw new Error(`${child.id} is already in this scene`)
        }
        const targetPath = this.#pathOf(target)
        this.#sceneTree.addNodeAt(targetPath, {
            gameObject: child,
            children: new Map(),
        })
        this.#parents.set(child.id, target)
        this.#invalidateWorld()
    }

    public reparentObject(child: IGameObject, target?: IGameObject) {
        if (!this.#parents.has(child.id)) {
            throw new Error(`Position record not found for ${child.id}`)
        }
        if (this.#parents.get(child.id) === target) {
            return
        }
        const childPosition = this.#pathOf(child)!
        for (
            let ancestor = target;
            ancestor;
            ancestor = this.#parents.get(ancestor.id)
        ) {
            if (ancestor === child) {
                throw new Error(
                    `Reparenting ${child.id} beneath itself would create a cycle`
                )
            }
        }
        const targetPath = this.#pathOf(target)
        this.#sceneTree.reparentNode(targetPath, childPosition)
        this.#parents.set(child.id, target)
        this.#invalidateWorld()
    }

    public destroyObject(gameObject: IGameObject) {
        const childPosition = this.#pathOf(gameObject)
        if (!childPosition) {
            throw new Error(`Position record not found for ${gameObject.id}`)
        }
        const idsToRemove = this.#sceneTree.removeNode(childPosition)
        for (const id of idsToRemove) {
            this.#parents.delete(id)
            this.#world.delete(id)
        }
        this.#invalidateWorld()
    }
}
