import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import type { ISceneDocument } from '../src/runtime/document/types'

/**
 * The scene → standalone webapp compiler (server-side; runs inside the
 * editor dev server or the `editor:export` CLI). Generates a self-contained
 * Bun workspace member under `packages/exports/<name>/` that imports ONLY
 * `@wheezy/engine` + `@wheezy/editor/runtime` (no editor DOM code):
 *
 *   index.html / index.ts      boot: initEngine → fetch document → loadScene
 *   static/scene.wheezy.json   the serialized document
 *   static/assets/…            only the assets the document references
 *   dev.ts / scripts/build.ts  serve (:6980) / Bun.build → dist
 *   package.json / bunfig.toml workspace deps + shared wgsl plugin
 */

export interface IExportResult {
    dir: string
    filesWritten: number
}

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

const indexTs = `import { engine, initEngine } from '@wheezy/engine'
import { loadScene } from '@wheezy/editor/runtime'

const canvas = document.getElementById('webgpu-canvas') as HTMLCanvasElement

const run = async () => {
    await initEngine({ canvas, autoResize: true })

    const response = await fetch('./static/scene.wheezy.json')
    if (!response.ok) {
        throw new Error(\`scene load failed (HTTP \${response.status})\`)
    }
    const scene = await loadScene(await response.json(), {
        assetBase: './static/',
    })
    engine.scene = scene
    engine.render()
}

run()
`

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
            description: `Exported wheezy scene: ${name}`,
            scripts: {
                dev: 'bun --hot dev.ts',
                build: 'bun scripts/build.ts',
            },
            dependencies: {
                '@wheezy/engine': '0.1.0',
                '@wheezy/editor': '0.1.0',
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
    const name = sanitizeName(document.meta?.name ?? 'game')
    const dir = `${exportsRoot}/${name}`.replaceAll('\\', '/')

    // regenerate everything EXCEPT node_modules — re-exporting an installed
    // app must not break its workspace links
    if (existsSync(dir)) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules') {
                continue
            }
            rmSync(`${dir}/${entry.name}`, { recursive: true, force: true })
        }
    }
    mkdirSync(`${dir}/static/assets`, { recursive: true })
    mkdirSync(`${dir}/scripts`, { recursive: true })

    let filesWritten = 0
    const write = async (path: string, data: string | Blob | ArrayBuffer) => {
        await Bun.write(path, data)
        filesWritten++
    }

    await write(
        `${dir}/static/scene.wheezy.json`,
        JSON.stringify(document, null, 2)
    )

    // copy only the assets the document references
    for (const asset of Object.values(document.assets ?? {})) {
        if (asset.kind === 'glb') {
            await write(
                `${dir}/static/${asset.path}`,
                Bun.file(`${projectDir}/${asset.path}`)
            )
        } else if (asset.kind === 'cubemap') {
            for (const face of CUBEMAP_FACES) {
                const relative = `${asset.basePath}_${face}.${asset.format}`
                await write(
                    `${dir}/static/${relative}`,
                    Bun.file(`${projectDir}/${relative}`)
                )
            }
        }
    }

    await write(`${dir}/index.html`, htmlTemplate(document.meta?.name ?? name))
    await write(`${dir}/index.ts`, indexTs)
    await write(`${dir}/dev.ts`, devTs)
    await write(`${dir}/scripts/build.ts`, buildTs)
    await write(`${dir}/package.json`, packageJson(name))
    await write(`${dir}/bunfig.toml`, bunfig)

    return { dir, filesWritten }
}
