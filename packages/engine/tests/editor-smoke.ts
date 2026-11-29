import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'

const editor = 'http://localhost:6970/'
if (!(await fetch(editor).catch(() => undefined))?.ok) {
    throw new Error(
        'Start the editor with `bun run editor:dev` before this test'
    )
}
const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
].filter((value): value is string => !!value)
const executable = candidates.find(existsSync)
if (!executable) throw new Error('Set CHROME_PATH to Chrome/Chromium')

const profile = `${import.meta.dir}/../benchmark/.editor-${process.pid}`
const output = `${import.meta.dir}/../benchmark/results`
await mkdir(output, { recursive: true })
const chrome = Bun.spawn(
    [
        executable,
        '--headless=new',
        '--remote-debugging-port=9334',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--enable-unsafe-swiftshader',
        '--window-size=1440,900',
        'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' }
)

let ws: WebSocket | undefined
let browserWs: WebSocket | undefined
try {
    let pages: any[] = []
    for (let i = 0; i < 100; i++) {
        try {
            pages = await (
                await fetch('http://localhost:9334/json/list')
            ).json()
            if (pages.some((page) => page.type === 'page')) break
        } catch {}
        await Bun.sleep(100)
    }
    const target = pages.find((page) => page.type === 'page')
    if (!target) throw new Error('No browser page')
    ws = new WebSocket(target.webSocketDebuggerUrl)
    const pending = new Map<
        number,
        { resolve: (value: any) => void; reject: (error: Error) => void }
    >()
    const issues: string[] = []
    let id = 0
    ws.onmessage = ({ data }) => {
        const message = JSON.parse(data)
        if (message.id) {
            const request = pending.get(message.id)
            if (request) {
                pending.delete(message.id)
                message.error
                    ? request.reject(new Error(JSON.stringify(message.error)))
                    : request.resolve(message.result)
            }
        } else if (message.method === 'Runtime.exceptionThrown') {
            issues.push(
                message.params.exceptionDetails.exception?.description ??
                    message.params.exceptionDetails.text
            )
        } else if (
            message.method === 'Runtime.consoleAPICalled' &&
            ['error', 'warning'].includes(message.params.type)
        ) {
            issues.push(
                message.params.args
                    .map((arg: any) => arg.value ?? arg.description ?? '')
                    .join(' ')
            )
        } else if (
            message.method === 'Log.entryAdded' &&
            ['error', 'warning'].includes(message.params.entry.level) &&
            message.params.entry.source !== 'network'
        ) {
            issues.push(message.params.entry.text)
        }
    }
    await new Promise<void>((resolve, reject) => {
        ws!.onopen = () => resolve()
        ws!.onerror = () => reject(new Error('CDP connection failed'))
    })
    const send = (method: string, params: Record<string, unknown> = {}) =>
        new Promise<any>((resolve, reject) => {
            const key = ++id
            pending.set(key, { resolve, reject })
            ws!.send(JSON.stringify({ id: key, method, params }))
        })
    const evaluate = (expression: string) =>
        send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        })
    await send('Runtime.enable')
    await send('Log.enable')
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
    })
    await send('Page.navigate', { url: editor })

    for (let i = 0; i < 300; i++) {
        const ready = await evaluate('!!globalThis.__wheezyEditor?.loaded()')
        if (ready.result.value) break
        await Bun.sleep(100)
    }
    const loaded = await evaluate(
        'JSON.stringify({loaded:__wheezyEditor.loaded(),nodes:__wheezyEditor.bindings.nodeEntries().length})'
    )
    const initial = JSON.parse(loaded.result.value)
    if (!initial.loaded || initial.nodes !== 5)
        throw new Error(`Default scene failed: ${loaded.result.value}`)

    const duplicate = await evaluate(`(async () => {
        const editor = globalThis.__wheezyEditor
        const id = crypto.randomUUID()
        await editor.createNode({
            name: 'DamagedHelmet duplicate',
            nodeId: id,
            parentNodeId: null,
            matrix: [1,0,0,0,0,1,0,0,0,0,1,0,2.4,2.4057884,2.7113688,1],
            components: [{type:'model',asset:'DamagedHelmet'}]
        })
        return editor.bindings.nodeEntries().length
    })()`)
    if (duplicate.result.value !== 6)
        throw new Error(`Duplicate model failed: ${JSON.stringify(duplicate)}`)
    const skybox = await evaluate(`(async () => {
        await __wheezyEditor.app.setSkybox({mode:'color',color:[0.08,0.15,0.25]})
        await __wheezyEditor.app.setSkybox(null)
        return true
    })()`)
    if (skybox.exceptionDetails)
        throw new Error(skybox.exceptionDetails.exception?.description)
    const modes = await evaluate(`(async () => {
        await __wheezyEditor.setMode('play')
        const play = __wheezyEditor.mode() === 'play' && !!__wheezyEditor.runtime()
        await __wheezyEditor.setMode('edit')
        return play && __wheezyEditor.mode() === 'edit' && !__wheezyEditor.runtime()
    })()`)
    if (!modes.result.value) throw new Error('Play/edit transition failed')
    await Bun.sleep(500)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    await writeFile(
        `${output}/editor-final.png`,
        Buffer.from(shot.data, 'base64')
    )
    await writeFile(
        `${output}/editor-final.json`,
        JSON.stringify(
            {
                initial,
                duplicateModels: duplicate.result.value,
                skyboxChanges: true,
                playEdit: true,
                issues,
            },
            null,
            2
        )
    )
    if (issues.length)
        throw new Error(`Browser issues:\n${issues.join('\n---\n')}`)
    console.log(
        'Editor smoke passed: default scene, duplicate GLB, skybox changes, play/edit, zero issues'
    )

    const version = await (
        await fetch('http://localhost:9334/json/version')
    ).json()
    browserWs = new WebSocket(version.webSocketDebuggerUrl)
    await new Promise<void>((resolve) => (browserWs!.onopen = () => resolve()))
    browserWs.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
} finally {
    ws?.close()
    browserWs?.close()
    await Promise.race([chrome.exited, Bun.sleep(5000)])
    if (chrome.exitCode === null) chrome.kill()
    for (let i = 0; i < 20; i++) {
        try {
            await rm(profile, { recursive: true, force: true })
            break
        } catch {
            await Bun.sleep(250)
        }
    }
}
