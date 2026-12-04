import { expect, test } from 'bun:test'
import { generateApp } from '../scripts/codegen'
import {
    type IDecalComponentJson,
    type ISceneDocument,
    type TComponentJson,
} from '../src/runtime/document/types'

/**
 * Codegen parity with `runtime/document/components.ts` for decals: the same
 * construction arguments (degrees → radians, local placement, material refs)
 * must be emitted as plain `@wheezy/engine` calls, and identical materials
 * must share one upload.
 */

const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

const documentWith = (
    components: TComponentJson[],
    assets: ISceneDocument['assets'] = {
        hole: { kind: 'image', path: 'assets/hole.png' },
        'hole-n': { kind: 'image', path: 'assets/hole-n.png' },
    }
) =>
    ({
        nodes: [
            {
                id: 'crate',
                name: 'Crate',
                parent: null,
                transform: { matrix: MATRIX },
                components,
            },
        ],
        assets,
    }) as unknown as ISceneDocument

const decal = (overrides: Partial<IDecalComponentJson> = {}) =>
    ({
        type: 'decal',
        material: {},
        position: [0, 0, 0],
        normal: [0, 0, 1],
        roll: 0,
        size: [0.5, 0.5, 0.2],
        ...overrides,
    }) as IDecalComponentJson

test('an exported decal uploads its maps and attaches to its node', () => {
    const { main } = generateApp(
        documentWith([
            decal({
                material: {
                    baseColor: 'hole',
                    normal: 'hole-n',
                    metallic: 0.25,
                    roughness: 0.75,
                    occlusion: 0.5,
                    normalScale: 1.5,
                    affectsOrm: true,
                },
                position: [0.1, 0.2, 0.3],
                roll: 90,
                opacity: 0.75,
                lifetime: 12,
                fadeTime: 2,
                priority: 3,
                angleFade: 60,
            }),
        ])
    )

    expect(main).toContain('    Decal,')
    expect(main).toContain(
        'const decalMaterial1 = await scene.decals.createMaterial({'
    )
    expect(main).toContain(
        "    baseColor: await createImageBitmap(await (await fetch('./static/assets/hole.png')).blob()),"
    )
    expect(main).toContain(
        "    normal: await createImageBitmap(await (await fetch('./static/assets/hole-n.png')).blob()),"
    )
    expect(main).toContain('    metallic: 0.25,')
    expect(main).toContain('    normalScale: 1.5,')
    expect(main).toContain('    affectsOrm: true,')
    expect(main).toContain('new Decal(crate, scene.decals, {')
    expect(main).toContain('    material: decalMaterial1,')
    expect(main).toContain('    position: vec3.create(0.1, 0.2, 0.3),')
    expect(main).toContain('    normal: vec3.create(0, 0, 1),')
    // the document authors degrees; the engine component takes radians
    expect(main).toContain('    roll: 1.570796,')
    expect(main).toContain('    size: vec3.create(0.5, 0.5, 0.2),')
    expect(main).toContain('    opacity: 0.75,')
    expect(main).toContain('    lifetime: 12,')
    expect(main).toContain('    fadeTime: 2,')
    expect(main).toContain('    priority: 3,')
    expect(main).toContain('    angleFade: 60,')
})

test('omitted decal properties are not emitted', () => {
    const { main } = generateApp(documentWith([decal()]))
    expect(main).not.toContain('opacity:')
    expect(main).not.toContain('lifetime:')
    expect(main).not.toContain('priority:')
    expect(main).not.toContain('affectsOrm:')
    expect(main).toContain('    roll: 0,')
})

test('identical decal materials share one upload', () => {
    const material = { baseColor: 'hole' }
    const { main } = generateApp(
        documentWith([
            decal({ material, position: [0, 0, 0] }),
            decal({ material, position: [1, 0, 0] }),
        ])
    )
    expect((main.match(/createMaterial\(/g) ?? []).length).toBe(1)
    expect(main).toContain('    material: decalMaterial1,')
    // both decals still get their own component
    expect(
        (main.match(/new Decal\(crate, scene\.decals, \{/g) ?? []).length
    ).toBe(2)
})

test('different decal materials upload separately', () => {
    const { main } = generateApp(
        documentWith([
            decal({ material: { baseColor: 'hole' } }),
            decal({ material: { baseColor: 'hole', metallic: 1 } }),
        ])
    )
    expect((main.match(/createMaterial\(/g) ?? []).length).toBe(2)
    expect(main).toContain('const decalMaterial2 = await scene.decals')
})

test('a decal referencing an unknown image asset is skipped, not fatal', () => {
    const { main } = generateApp(
        documentWith([decal({ material: { baseColor: 'nope' } })])
    )
    expect(main).toContain(
        "// baseColor references unknown image asset 'nope' — skipped"
    )
    expect(main).not.toContain('fetch(')
    // the decal itself is still emitted, with its remaining (default) channels
    expect(main).toContain('new Decal(crate, scene.decals, {')
})
