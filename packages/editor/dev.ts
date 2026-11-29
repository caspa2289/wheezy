import page from './index.html'
import {
    exportApp,
    exportProject,
    type TProjectDocuments,
} from './scripts/export-core'
import type { ISceneDocument } from './src/runtime/document/types'
import type { IProjectDocument } from './src/runtime/project/types'
import { createScript, openScriptInIde } from './scripts/script-tools'

const transpiler = new Bun.Transpiler({ loader: 'ts' })
const projectDir = import.meta.dir + '/project'

const listFiles = async (directory: string) => {
    const files: string[] = []
    for await (const file of new Bun.Glob('**/*').scan(directory)) {
        files.push(file.replaceAll('\\', '/'))
    }
    return files
}

const server = Bun.serve({
    port: 6970,
    routes: {
        '/': page,
        // lists the project's asset files for the editor's Assets panel
        '/__assets': async () => {
            const files: string[] = []
            for await (const file of new Bun.Glob('**/*').scan(
                import.meta.dir + '/project/assets'
            )) {
                files.push(file.replaceAll('\\', '/'))
            }
            return Response.json(files)
        },
        '/__scripts': async (req) => {
            if (req.method === 'POST') {
                try {
                    const { name } = (await req.json()) as { name?: string }
                    const result = await createScript(projectDir, name ?? '')
                    return Response.json(result, { status: 201 })
                } catch (error) {
                    return new Response(String(error), { status: 400 })
                }
            }
            return Response.json(await listFiles(`${projectDir}/scripts`))
        },
        '/__open-script': async (req) => {
            if (req.method !== 'POST') {
                return new Response('POST only', { status: 405 })
            }
            try {
                const { path } = (await req.json()) as { path?: string }
                await openScriptInIde(projectDir, path ?? '')
                return new Response('ok')
            } catch (error) {
                return new Response(String(error), { status: 400 })
            }
        },
        '/__prefabs': async () =>
            Response.json(
                await listFiles(import.meta.dir + '/project/prefabs')
            ),
        // exports a posted project (or a legacy single scene document) as a
        // standalone static webapp under packages/exports/<name>/
        '/__export': async (req) => {
            if (req.method !== 'POST') {
                return new Response('POST only', { status: 405 })
            }
            try {
                const body = (await req.json()) as
                    | ISceneDocument
                    | {
                          project: IProjectDocument
                          documents: TProjectDocuments
                      }
                const result =
                    'project' in body
                        ? await exportProject(
                              body.project,
                              body.documents,
                              projectDir,
                              import.meta.dir + '/../exports'
                          )
                        : await exportApp(
                              body,
                              projectDir,
                              import.meta.dir + '/../exports'
                          )
                return Response.json(result)
            } catch (error) {
                return new Response(String(error), { status: 500 })
            }
        },
        // GET serves project files; PUT writes them (editor Save + asset
        // import) — this Bun version rejects method-prefixed route keys, so
        // the method is switched inside the handler. Writes are confined to
        // the project directory (traversal rejected).
        '/project/*': async (req) => {
            const url = new URL(req.url)
            const relative = decodeURIComponent(
                url.pathname.slice('/project/'.length)
            )
            if (
                relative.length === 0 ||
                relative.startsWith('/') ||
                relative.split('/').includes('..')
            ) {
                return new Response('invalid path', { status: 400 })
            }
            if (req.method === 'PUT') {
                await Bun.write(
                    `${projectDir}/${relative}`,
                    await req.arrayBuffer()
                )
                return new Response('ok')
            }
            const file = Bun.file(`${projectDir}/${relative}`)
            if (relative.startsWith('scripts/') && relative.endsWith('.ts')) {
                const source = transpiler.transformSync(await file.text())
                return new Response(source, {
                    headers: {
                        'content-type': 'text/javascript; charset=utf-8',
                    },
                })
            }
            return new Response(file)
        },
    },
})

console.log(`Wheezy editor dev server: http://localhost:${server.port}`)
