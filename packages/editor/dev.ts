import page from './index.html'
import { exportApp } from './scripts/export-core'
import type { ISceneDocument } from './src/runtime/document/types'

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
        // compiles the POSTed scene document into a standalone webapp under
        // packages/exports/<name>/ (the toolbar's Export button)
        '/__export': async (req) => {
            if (req.method !== 'POST') {
                return new Response('POST only', { status: 405 })
            }
            try {
                const document = (await req.json()) as ISceneDocument
                const result = await exportApp(
                    document,
                    import.meta.dir + '/project',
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
            if (req.method === 'PUT') {
                if (
                    relative.length === 0 ||
                    relative.startsWith('/') ||
                    relative.split('/').includes('..')
                ) {
                    return new Response('invalid path', { status: 400 })
                }
                await Bun.write(
                    import.meta.dir + '/project/' + relative,
                    await req.arrayBuffer()
                )
                return new Response('ok')
            }
            return new Response(
                Bun.file(import.meta.dir + '/project/' + relative)
            )
        },
    },
})

console.log(`Wheezy editor dev server: http://localhost:${server.port}`)
