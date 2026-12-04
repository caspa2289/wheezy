import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import {
    normalizeSceneDocument,
    type ISceneDocument,
} from '../src/runtime/document/types'
import {
    createSingleSceneProject,
    normalizeProjectDocument,
    type IProjectDocument,
} from '../src/runtime/project/types'

/** Scene documents become a lazy-loaded, multi-scene static web application. */

export interface IExportResult {
    dir: string
    filesWritten: number
}

export type TProjectDocuments = Record<string, ISceneDocument>

const CUBEMAP_FACES = ['px', 'nx', 'py', 'ny', 'pz', 'nz']

const sanitizeName = (name: string): string =>
    name
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'game'

const htmlTemplate = (title: string) => `<!doctype html>
<html style="width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden">
    <head>
        <meta charset="utf-8" />
        <title>${title}</title>
        <script type="module" src="index.ts"></script>
    </head>
    <body style="width: 100%; height: 100%; margin: 0; padding: 0">
        <canvas id="webgpu-canvas" style="width: 100%; height: 100%"></canvas>
    </body>
</html>
`

const indexTs = (project: IProjectDocument, scriptPaths: string[]) => {
    const scenes = project.scenes.map((scene) => ({
        ...scene,
        path: `scenes/${scene.id}.wheezy.json`,
    }))
    const loaders = scriptPaths.map((path) => {
        const relative = path.slice('scripts/'.length)
        return `    ${JSON.stringify(path)}: () => import(${JSON.stringify(`./src/scripts/${relative}`)}),`
    })
    return `import { engine, IndexedDbSaveStore, initEngine } from '@wheezy/engine'
import {
    registerDocumentScenes,
    ScriptLibrary,
    type IScriptModule,
} from '@wheezy/editor/runtime'

const canvas = document.getElementById('webgpu-canvas') as HTMLCanvasElement
const scriptLoaders: Record<string, () => Promise<IScriptModule>> = {
${loaders.join('\n')}
}
const scriptLibrary = new ScriptLibrary(async (_assetId, asset) => {
    const loader = scriptLoaders[asset.path]
    if (!loader) throw new Error(\`Script '\${asset.path}' is not exported\`)
    return loader()
})

const run = async () => {
    await initEngine({ canvas, autoResize: true })
    engine.saves.configure({
        projectId: ${JSON.stringify(project.id)},
        projectVersion: '1',
        store: new IndexedDbSaveStore(${JSON.stringify(project.id)}),
    })
    registerDocumentScenes(engine.scenes, ${JSON.stringify(scenes)}, {
        assetBase: './static/',
        scriptLibrary,
    })
    await engine.scenes.change(${JSON.stringify(project.startupScene)})
    engine.render()
}

run().catch((error) => {
    console.error('Wheezy project failed to start', error)
})
`
}

const devTs = `import page from './index.html'

const server = Bun.serve({
    port: 6980,
    routes: {
        '/': page,
        '/static/*': (req) => {
            const url = new URL(req.url)
            return new Response(
                Bun.file(
                    import.meta.dir + '/static' + url.pathname.slice('/static'.length)
                )
            )
        },
    },
})

console.log(\`Exported game dev server: http://localhost:\${server.port}\`)
`

const buildTs = `import { $ } from 'bun'
import wgslPlugin from '../../../../scripts/wgsl-plugin'

await $\`rm -rf dist\`

const result = await Bun.build({
    entrypoints: ['./index.html'],
    outdir: './dist',
    sourcemap: 'inline',
    define: {
        'process.env.NODE_ENV': '"production"',
    },
    naming: {
        entry: '[name].[ext]',
        chunk: '[name]-[hash].[ext]',
        asset: '[name]-[hash].[ext]',
    },
    plugins: [wgslPlugin],
})

if (!result.success) {
    console.error(result.logs)
    process.exit(1)
}

for await (const file of new Bun.Glob('**/*').scan('static')) {
    await Bun.write(\`dist/static/\${file}\`, Bun.file(\`static/\${file}\`))
}

console.log('Build complete → dist/')
`

const packageJson = (name: string) =>
    JSON.stringify(
        {
            name: `@wheezy/export-${name}`,
            version: '0.1.0',
            private: true,
            description: `Exported wheezy project: ${name}`,
            scripts: {
                dev: 'bun --hot dev.ts',
                build: 'bun scripts/build.ts',
            },
            dependencies: {
                '@wheezy/editor': '0.1.0',
                '@wheezy/engine': '0.1.0',
                'wgpu-matrix': '3.0.1',
            },
        },
        null,
        4
    )

const bunfig = `[serve.static]
plugins = ["../../../scripts/wgsl-plugin.ts"]
`

export async function exportApp(
    document: ISceneDocument,
    projectDir: string,
    exportsRoot: string
): Promise<IExportResult> {
    document = normalizeSceneDocument(document)
    const name = document.meta?.name || 'game'
    const project = createSingleSceneProject(
        `scenes/${sanitizeName(name)}.wheezy.json`,
        name
    )
    project.id = sanitizeName(name)
    return exportProject(
        project,
        { [project.startupScene]: document },
        projectDir,
        exportsRoot
    )
}

export async function exportProject(
    sourceProject: IProjectDocument,
    documents: TProjectDocuments,
    projectDir: string,
    exportsRoot: string
): Promise<IExportResult> {
    const project = normalizeProjectDocument(sourceProject)
    const name = sanitizeName(project.id)
    const dir = `${exportsRoot}/${name}`.replaceAll('\\', '/')

    if (existsSync(dir)) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules') continue
            rmSync(`${dir}/${entry.name}`, { recursive: true, force: true })
        }
    }
    mkdirSync(`${dir}/static/assets`, { recursive: true })
    mkdirSync(`${dir}/static/scenes`, { recursive: true })
    mkdirSync(`${dir}/scripts`, { recursive: true })

    let filesWritten = 0
    const write = async (path: string, data: string | Blob | ArrayBuffer) => {
        await Bun.write(path, data)
        filesWritten++
    }

    const scriptPaths = new Set<string>()
    const copiedAssets = new Set<string>()
    for (const scene of project.scenes) {
        const source = documents[scene.id]
        if (!source) {
            throw new Error(`Scene '${scene.id}' has no export document`)
        }
        const document = normalizeSceneDocument(source)
        await write(
            `${dir}/static/scenes/${scene.id}.wheezy.json`,
            JSON.stringify(document, null, 2)
        )
        for (const asset of Object.values(document.assets ?? {})) {
            if (asset.kind === 'script') {
                scriptPaths.add(asset.path)
            } else if (
                asset.kind === 'glb' ||
                asset.kind === 'audio' ||
                asset.kind === 'image'
            ) {
                if (copiedAssets.has(asset.path)) continue
                copiedAssets.add(asset.path)
                await write(
                    `${dir}/static/${asset.path}`,
                    Bun.file(`${projectDir}/${asset.path}`)
                )
            } else if (asset.kind === 'cubemap') {
                for (const face of CUBEMAP_FACES) {
                    const relative = `${asset.basePath}_${face}.${asset.format}`
                    if (copiedAssets.has(relative)) continue
                    copiedAssets.add(relative)
                    await write(
                        `${dir}/static/${relative}`,
                        Bun.file(`${projectDir}/${relative}`)
                    )
                }
            }
        }
    }

    if (scriptPaths.size > 0) {
        for await (const file of new Bun.Glob('**/*.ts').scan(
            `${projectDir}/scripts`
        )) {
            scriptPaths.add(`scripts/${file.replaceAll('\\', '/')}`)
        }
    }
    for (const path of scriptPaths) {
        if (!path.startsWith('scripts/') || !path.endsWith('.ts')) {
            throw new Error(`Invalid script asset path '${path}'`)
        }
        const relative = path.slice('scripts/'.length)
        await write(
            `${dir}/src/scripts/${relative}`,
            Bun.file(`${projectDir}/${path}`)
        )
    }

    await write(`${dir}/index.html`, htmlTemplate(name))
    await write(`${dir}/index.ts`, indexTs(project, [...scriptPaths].sort()))
    await write(`${dir}/dev.ts`, devTs)
    await write(`${dir}/scripts/build.ts`, buildTs)
    await write(`${dir}/package.json`, packageJson(name))
    await write(`${dir}/bunfig.toml`, bunfig)

    return { dir, filesWritten }
}
