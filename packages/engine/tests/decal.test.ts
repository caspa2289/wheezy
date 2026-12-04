import { describe, expect, test } from 'bun:test'
import { mat4, vec3, vec4, type Vec3 } from 'wgpu-matrix'
import { Decal } from '../src/engine/core/Decal'
import { DecalSystem } from '../src/engine/core/Decal/DecalSystem'
import { GameObject } from '../src/engine/core/GameObject'
import { ObjectManager } from '../src/engine/core/ObjectManager'
import { Transform } from '../src/engine/core/Transform'
import {
    DECAL_CHANNELS,
    EntityTypes,
    type IDecalMaterial,
    type IMaterialTexture,
    type IPhysicsSystem,
    type IRaycastHit,
    type IScene,
} from '../src/engine/types'

/**
 * The decal system's CPU side is device-free (only `createMaterial` touches the
 * GPU), so registration, lifetime, capacity and world→local placement are all
 * testable with a plain ObjectManager and a stubbed raycast.
 */
const stubTexture = () =>
    ({ view: {}, sampler: {} }) as unknown as IMaterialTexture

const stubMaterial = (name: string): IDecalMaterial => ({
    name,
    baseColorTexture: stubTexture(),
    normalTexture: stubTexture(),
    metallicRoughnessTexture: stubTexture(),
    emissionTexture: stubTexture(),
    baseColorFactor: vec4.create(1, 1, 1, 1),
    emissiveFactor: vec3.create(),
    metallic: 0,
    roughness: 1,
    occlusion: 1,
    normalScale: 1,
    channels: DECAL_CHANNELS.baseColor,
})

function createStubScene() {
    const objectManager = new ObjectManager()
    // mutable so a test can attach the node first and set the hit afterwards
    const state: { hit?: IRaycastHit } = {}
    const physics = {
        raycast() {
            return state.hit
        },
    } as unknown as IPhysicsSystem
    const scene = { objectManager, physics } as unknown as IScene
    const root = new GameObject()
    objectManager.addObject(root)
    new Transform(root, mat4.identity())
    return { scene, objectManager, root, state }
}

function attachNode(
    objectManager: ObjectManager,
    root: GameObject,
    name: string,
    matrix = mat4.identity()
) {
    const node = new GameObject()
    node.name = name
    new Transform(node, matrix)
    objectManager.addObject(node, root)
    return node
}

/** component-local vec3 → plain numbers, for readable assertions */
const xyz = (value: Vec3) => [value[0]!, value[1]!, value[2]!]

describe('decal system', () => {
    test('one GameObject carries several independent decals', () => {
        const { scene, objectManager, root } = createStubScene()
        const crate = attachNode(objectManager, root, 'crate')

        const decals = new DecalSystem(scene)
        const first = new Decal(crate, decals, { material: stubMaterial('a') })
        const second = new Decal(crate, decals, { material: stubMaterial('b') })
        const third = new Decal(crate, decals, { material: stubMaterial('c') })

        expect(decals.decals.length).toBe(3)
        expect(crate.getComponents(EntityTypes.decal)).toEqual([
            first,
            second,
            third,
        ])
        expect(decals.forGameObject(crate).length).toBe(3)
        // each decal keeps its own material/placement — they do not overwrite
        expect(first.material.name).toBe('a')
        expect(third.material.name).toBe('c')

        second.destroy()
        expect(decals.decals.length).toBe(2)
        expect(crate.getComponents(EntityTypes.decal)).toEqual([first, third])
        // subtree teardown calls destroy() again — that must not double-splice
        second.destroy()
        expect(decals.decals.length).toBe(2)
    })

    test('expires decals by lifetime and fades them before they go', () => {
        const { scene, objectManager, root } = createStubScene()
        const node = attachNode(objectManager, root, 'wall')

        const decals = new DecalSystem(scene)
        const permanent = new Decal(node, decals, {
            material: stubMaterial('permanent'),
        })
        const temporary = new Decal(node, decals, {
            material: stubMaterial('temporary'),
            lifetime: 2,
            fadeTime: 1,
        })

        expect(permanent.remaining).toBe(Infinity)
        expect(permanent.fade).toBe(1)
        expect(temporary.fade).toBe(1)

        decals.update(1.5)
        expect(temporary.remaining).toBeCloseTo(0.5)
        // inside the fade window the decal is still drawn, but weakened
        expect(temporary.alive).toBe(true)
        expect(temporary.fade).toBeCloseTo(0.5)
        expect(decals.decals.length).toBe(2)

        decals.update(1)
        expect(decals.decals).toEqual([permanent])
        expect(node.getComponents(EntityTypes.decal)).toEqual([permanent])
        // dt = 0 (the engine's first rendered frame) must not consume lifetime
        decals.update(0)
        expect(permanent.remaining).toBe(Infinity)
    })

    test('evicts the oldest decal once the capacity is reached', () => {
        const { scene, objectManager, root } = createStubScene()
        const node = attachNode(objectManager, root, 'wall')

        const decals = new DecalSystem(scene)
        decals.maxDecals = 2
        const first = new Decal(node, decals, { material: stubMaterial('1st') })
        const second = new Decal(node, decals, {
            material: stubMaterial('2nd'),
        })
        const third = new Decal(node, decals, { material: stubMaterial('3rd') })

        expect(decals.decals).toEqual([second, third])
        expect(first.alive).toBe(false)
        expect(node.getComponents(EntityTypes.decal)).toEqual([second, third])

        // a hard cap discards the newcomer instead
        decals.evictOldest = false
        const rejected = new Decal(node, decals, {
            material: stubMaterial('rejected'),
        })
        expect(decals.decals).toEqual([second, third])
        expect(rejected.alive).toBe(false)
    })

    test('converts a world hit into a rotated receiver node frame', () => {
        const { scene, objectManager, root } = createStubScene()
        // a receiver rotated 90° about Y and moved 2 units along +X
        const node = attachNode(
            objectManager,
            root,
            'crate',
            mat4.multiply(
                mat4.translation(vec3.create(2, 0, 0)),
                mat4.rotationY(Math.PI / 2)
            )
        )

        const decals = new DecalSystem(scene)
        const local = decals.toLocalPlacement(
            node,
            vec3.create(2, 0, 0),
            vec3.create(1, 0, 0)
        )
        // the world hit sits exactly on the node origin
        expect(local.position[0]!).toBeCloseTo(0)
        expect(local.position[1]!).toBeCloseTo(0)
        expect(local.position[2]!).toBeCloseTo(0)
        // the node's local +Z points at world +X after a +90° Y rotation
        expect(xyz(local.normal)[0]!).toBeCloseTo(0)
        expect(xyz(local.normal)[1]!).toBeCloseTo(0)
        expect(xyz(local.normal)[2]!).toBeCloseTo(1)

        const offset = decals.toLocalPlacement(
            node,
            vec3.create(2, 0, 1),
            vec3.create(1, 0, 0)
        )
        // world +Z is the node's local -X, so the hit lands one unit left
        expect(offset.position[0]!).toBeCloseTo(-1)
        expect(offset.position[2]!).toBeCloseTo(0)
    })

    test('derives the roll that keeps a decal upright on a floor', () => {
        const { scene, objectManager, root } = createStubScene()
        const floor = attachNode(objectManager, root, 'floor')
        const decals = new DecalSystem(scene)
        const up = vec3.create(0, 1, 0)

        // with the node at identity, the zero-roll in-plane up is world +X, so
        // asking for +X needs no roll and asking for +Z needs a quarter turn
        const alongX = decals.toLocalPlacement(
            floor,
            vec3.create(),
            up,
            vec3.create(1, 0, 0)
        )
        expect(alongX.roll).toBeCloseTo(0)
        expect(xyz(alongX.normal)).toEqual([0, 1, 0])

        const alongZ = decals.toLocalPlacement(
            floor,
            vec3.create(),
            up,
            vec3.create(0, 0, 1)
        )
        expect(alongZ.roll).toBeCloseTo(-Math.PI / 2)

        // the default reference (world up) is degenerate on a floor, so the
        // system falls back to the engine's forward instead of returning NaN
        const defaulted = decals.toLocalPlacement(floor, vec3.create(), up)
        expect(Number.isFinite(defaulted.roll)).toBe(true)
    })

    test('spawnAt attaches the decal to the object the ray hit', () => {
        const { scene, objectManager, root, state } = createStubScene()
        const wall = attachNode(objectManager, root, 'wall')
        state.hit = {
            gameObject: wall,
            toi: 3,
            point: vec3.create(0, 1, -3),
            normal: vec3.create(0, 0, 1),
        }
        const decals = new DecalSystem(scene)

        const spawned = decals.spawnAt(
            vec3.create(0, 1, 0),
            vec3.create(0, 0, -1),
            {
                material: stubMaterial('bullet'),
                size: vec3.create(0.2, 0.2, 0.1),
                lifetime: 5,
            }
        )

        expect(spawned).toBeDefined()
        const decal = spawned!
        expect(decal.parent).toBe(wall)
        expect(wall.getComponents(EntityTypes.decal)).toEqual([decal])
        expect(decals.decals).toEqual([decal])
        // the wall sits at the origin, so the world hit is already local
        expect(xyz(decal.position)).toEqual([0, 1, -3])
        expect(xyz(decal.normal)).toEqual([0, 0, 1])
        // size lives in a Float32Array, so compare with a tolerance
        expect(decal.size[0]!).toBeCloseTo(0.2, 5)
        expect(decal.size[1]!).toBeCloseTo(0.2, 5)
        expect(decal.size[2]!).toBeCloseTo(0.1, 5)
        expect(decal.remaining).toBe(5)
    })

    test('spawnAt does nothing when the ray misses', () => {
        const { scene, objectManager, root } = createStubScene()
        attachNode(objectManager, root, 'wall')
        const decals = new DecalSystem(scene)
        expect(
            decals.spawnAt(vec3.create(), vec3.create(0, 0, -1), {
                material: stubMaterial('none'),
            })
        ).toBeUndefined()
        expect(decals.decals.length).toBe(0)
    })

    test('dispose detaches every decal from its GameObject', () => {
        const { scene, objectManager, root } = createStubScene()
        const node = attachNode(objectManager, root, 'wall')

        const decals = new DecalSystem(scene)
        new Decal(node, decals, { material: stubMaterial('a') })
        new Decal(node, decals, { material: stubMaterial('b') })
        expect(node.getComponents(EntityTypes.decal).length).toBe(2)

        decals.dispose()
        expect(decals.decals.length).toBe(0)
        expect(node.getComponents(EntityTypes.decal).length).toBe(0)
    })
})
