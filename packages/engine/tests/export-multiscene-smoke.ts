import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'

const url = process.env.WHEEZY_EXPORT_URL ?? 'http://localhost:6981/'
if (!(await fetch(url).catch(() => undefined))?.ok) {
    throw new Error('Serve the exported static app and set WHEEZY_EXPORT_URL')
}
const executable = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
]
    .filter((value): value is string => !!value)
    .find(existsSync)
if (!executable) throw new Error('Set CHROME_PATH to Chrome/Chromium')
const profile = `${import.meta.dir}/../benchmark/.export-multi-${process.pid}`
const chrome = Bun.spawn(
    [
        executable,
        '--headless=new',
        '--remote-debugging-port=9336',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--enable-unsafe-swiftshader',
        'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' }
)
let ws: WebSocket | undefined
try {
    let pages: any[] = []
    for (let i = 0; i < 100; i++) {
        try {
            pages = await (
                await fetch('http://localhost:9336/json/list')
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
        { resolve: (value: any) => void; reject: (reason: Error) => void }
    >()
    const issues: string[] = []
    const requests: string[] = []
    let id = 0
    ws.onmessage = ({ data }) => {
        const message = JSON.parse(data)
        if (message.id) {
            const request = pending.get(message.id)
            if (!request) return
            pending.delete(message.id)
            message.error
                ? request.reject(new Error(JSON.stringify(message.error)))
                : request.resolve(message.result)
        } else if (message.method === 'Runtime.exceptionThrown') {
            issues.push(
                message.params.exceptionDetails.exception?.description ??
                    message.params.exceptionDetails.text
            )
        } else if (
            message.method === 'Runtime.consoleAPICalled' &&
            message.params.type === 'error'
        ) {
            issues.push(
                message.params.args
                    .map((arg: any) => arg.value ?? arg.description ?? '')
                    .join(' ')
            )
        } else if (message.method === 'Network.requestWillBeSent') {
            requests.push(message.params.request.url)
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
    const evaluate = async (expression: string) => {
        const result = await send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        })
        if (result.exceptionDetails)
            throw new Error(
                result.exceptionDetails.exception?.description ??
                    result.exceptionDetails.text
            )
        return result.result.value
    }
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Page.enable')
    await send('Page.navigate', { url })
    for (let i = 0; i < 300; i++) {
        if (
            await evaluate(
                "globalThis.WheezyEngine?.scenes.activeId === 'default'"
            )
        )
            break
        await Bun.sleep(100)
    }
    const result = await evaluate(`(async () => {
        const engine = WheezyEngine
        if (engine.scenes.activeId !== 'default') throw new Error('Export did not start')
        const scene = engine.scene
        const [nodeId, object] = scene.bindings.nodeEntries()[0]
        const initialX = object.transform.matrix[12]
        object.transform.matrix[12] = initialX + 23
        engine.session.set('exported', true)
        await engine.scenes.change('fixture')
        const fixtureActive = engine.scenes.activeId
        await engine.scenes.change('default')
        const restoredX = engine.scene.bindings.gameObjectByNodeId(nodeId).transform.matrix[12]
        await engine.saves.save('static-smoke')
        await engine.scenes.change('fixture')
        await engine.saves.load('static-smoke')
        return {
            nodeId,
            fixtureActive,
            restoredX,
            initialX,
            loadedX: engine.scene.bindings.gameObjectByNodeId(nodeId).transform.matrix[12],
            active: engine.scenes.activeId,
            session: engine.session.get('exported'),
        }
    })()`)
    if (
        result.fixtureActive !== 'fixture' ||
        result.restoredX !== result.initialX + 23 ||
        result.loadedX !== result.initialX + 23 ||
        result.active !== 'default' ||
        result.session !== true
    ) {
        throw new Error(
            `Static export persistence failed: ${JSON.stringify(result)}`
        )
    }
    await send('Page.navigate', { url })
    for (let i = 0; i < 300; i++) {
        if (
            await evaluate(
                "globalThis.WheezyEngine?.scenes.activeId === 'default'"
            )
        ) {
            break
        }
        await Bun.sleep(100)
    }
    const reloaded = await evaluate(`(async () => {
        await WheezyEngine.saves.load('static-smoke')
        return {
            active: WheezyEngine.scenes.activeId,
            x: WheezyEngine.scene.bindings.gameObjectByNodeId(${JSON.stringify(result.nodeId)}).transform.matrix[12],
        }
    })()`)
    if (reloaded.active !== 'default' || reloaded.x !== result.initialX + 23) {
        throw new Error(
            `Save did not survive page reload: ${JSON.stringify(reloaded)}`
        )
    }
    if (
        requests.some((request) => new URL(request).pathname.startsWith('/__'))
    ) {
        throw new Error('Static export requested an editor dev-server endpoint')
    }
    if (issues.length) throw new Error(`Browser issues:\n${issues.join('\n')}`)
    console.log(
        'Static export smoke passed: two lazy scenes, scripts, snapshots, IndexedDB save, no editor API requests'
    )
} finally {
    ws?.close()
    chrome.kill()
    await Promise.race([chrome.exited, Bun.sleep(5000)])
    for (let i = 0; i < 20; i++) {
        try {
            await rm(profile, { recursive: true, force: true })
            break
        } catch {
            await Bun.sleep(250)
        }
    }
}
