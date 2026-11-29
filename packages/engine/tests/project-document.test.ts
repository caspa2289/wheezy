import { describe, expect, test } from 'bun:test'
import {
    createSingleSceneProject,
    duplicateSceneDocument,
    normalizeProjectDocument,
    PROJECT_FORMAT,
} from '../../editor/src/runtime/project/types'

describe('project documents', () => {
    test('normalizes a scene map into an ordered manifest', () => {
        const project = normalizeProjectDocument({
            format: PROJECT_FORMAT,
            id: 'game',
            startupScene: 'b',
            scenes: [
                { id: 'a', name: 'A', path: 'scenes/a.wheezy.json' },
                {
                    id: 'b',
                    name: 'B',
                    path: 'scenes/b.wheezy.json',
                    persistence: 'snapshot',
                },
            ],
        })

        expect(project.startupScene).toBe('b')
        expect(project.scenes.map((scene) => scene.id)).toEqual(['a', 'b'])
        expect(project.scenes[0]!.persistence).toBe('reset')
        expect(project.scenes[1]!.persistence).toBe('snapshot')
    })

    test('rejects duplicate scene ids and an invalid startup scene', () => {
        expect(() =>
            normalizeProjectDocument({
                format: PROJECT_FORMAT,
                id: 'game',
                startupScene: 'a',
                scenes: [
                    { id: 'a', name: 'A', path: 'scenes/a.json' },
                    { id: 'a', name: 'Again', path: 'scenes/b.json' },
                ],
            })
        ).toThrow('duplicate scene id')

        expect(() =>
            normalizeProjectDocument({
                format: PROJECT_FORMAT,
                id: 'game',
                startupScene: 'missing',
                scenes: [{ id: 'a', name: 'A', path: 'scenes/a.json' }],
            })
        ).toThrow('startup scene')
    })

    test('synthesizes a compatible one-scene project', () => {
        const project = createSingleSceneProject(
            'scenes/default.wheezy.json',
            'default'
        )
        expect(project.scenes).toHaveLength(1)
        expect(project.startupScene).toBe(project.scenes[0]!.id)
        expect(project.scenes[0]!.path).toBe('scenes/default.wheezy.json')
    })

    test('duplicates scene content with fresh node, component and reference ids', () => {
        const source = {
            format: 'wheezy-scene/3',
            meta: { name: 'source', editorVersion: '0.1.0' },
            assets: {},
            environment: {},
            nodes: [
                {
                    id: 'parent',
                    name: 'Parent',
                    parent: null,
                    transform: { matrix: [] },
                    components: [],
                },
                {
                    id: 'child',
                    name: 'Child',
                    parent: 'parent',
                    transform: { matrix: [] },
                    components: [
                        {
                            type: 'script' as const,
                            cid: 'component',
                            asset: 'script',
                            properties: { target: 'parent' },
                        },
                    ],
                },
            ],
        }
        const duplicate = duplicateSceneDocument(source, 'copy')
        expect(duplicate.nodes[0]!.id).not.toBe('parent')
        expect(duplicate.nodes[1]!.parent).toBe(duplicate.nodes[0]!.id)
        const script = duplicate.nodes[1]!.components[0]!
        if (script.type !== 'script') throw new Error('Expected script')
        expect(script.cid).not.toBe('component')
        expect(script.properties!.target).toBe(duplicate.nodes[0]!.id)
    })
})
