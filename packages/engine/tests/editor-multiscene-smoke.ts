import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'

const editor = 'http://localhost:6970/'
if (!(await fetch(editor).catch(() => undefined))?.ok) {
    throw new Error(
        'Start the editor with `bun run editor:dev` before this test'
    )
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

const profile = `${import.meta.dir}/../benchmark/.editor-multi-${process.pid}`
const chrome = Bun.spawn(
    [
        executable,
        '--headless=new',
        '--remote-debugging-port=9335',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--enable-unsafe-swiftshader',
        '--window-size=1440,900',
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
                await fetch('http://localhost:9335/json/list')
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
        if (result.exceptionDetails) {
            throw new Error(
                result.exceptionDetails.exception?.description ??
                    result.exceptionDetails.text
            )
        }
        return result.result.value
    }
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.navigate', { url: editor })
    for (let i = 0; i < 300; i++) {
        if (await evaluate('!!globalThis.__wheezyEditor?.loaded()')) break
        await Bun.sleep(100)
    }
    if (!(await evaluate('!!globalThis.__wheezyEditor?.loaded()'))) {
        throw new Error('Editor did not load')
    }

    const chrome = await evaluate(`(() => ({
        headerSceneRemoved: !document.getElementById('editor-scene-menu'),
        startupAction: !!document.querySelector('[data-scene-action="play-startup"]'),
        scrollbarWidth: getComputedStyle(document.getElementById('editor-scene-list')).scrollbarWidth,
    }))()`)
    if (
        !chrome.headerSceneRemoved ||
        !chrome.startupAction ||
        chrome.scrollbarWidth !== 'thin'
    ) {
        throw new Error(
            `Editor chrome styling failed: ${JSON.stringify(chrome)}`
        )
    }

    const dialogs = await evaluate(`(async () => {
        window.prompt = window.confirm = window.alert = () => {
            throw new Error('Native browser dialog used')
        }
        const app = __wheezyEditor.app
        const creating = app.createScene()
        await Promise.resolve()
        const createModal = document.querySelector('.ed-modal-backdrop')
        const createTitle = createModal?.querySelector('.ed-modal-title')?.textContent
        createModal?.querySelector('[data-dialog-cancel]')?.click()
        const created = await creating
        const deleting = app.deleteActiveScene()
        await Promise.resolve()
        const deleteModal = document.querySelector('.ed-modal-backdrop')
        const deleteTitle = deleteModal?.querySelector('.ed-modal-title')?.textContent
        deleteModal?.querySelector('[data-dialog-cancel]')?.click()
        const deleted = await deleting
        return {
            createTitle,
            deleteTitle,
            created,
            deleted,
            modalsClosed: !document.querySelector('.ed-modal-backdrop'),
        }
    })()`)
    if (
        dialogs.createTitle !== 'New scene' ||
        dialogs.deleteTitle !== 'Delete scene' ||
        dialogs.created !== null ||
        dialogs.deleted !== false ||
        !dialogs.modalsClosed
    ) {
        throw new Error(`In-editor dialogs failed: ${JSON.stringify(dialogs)}`)
    }

    const opened = await evaluate(`(async () => {
        const app = __wheezyEditor.app
        const rows = document.querySelectorAll('#editor-scene-list [data-scene-id]')
        const clickScene = async (id) => {
            document.querySelector('#editor-scene-list [data-scene-id="' + id + '"]').click()
            for (let i = 0; i < 300; i++) {
                const selected = document.querySelector('#editor-scene-list [data-scene-id="' + id + '"]').classList.contains('ed-selected')
                if (app.activeSceneId === id && selected) break
                await new Promise((resolve) => setTimeout(resolve, 20))
            }
        }
        const initialRows = rows.length
        await clickScene('fixture')
        const fixture = app.activeSceneId === 'fixture'
        const fixtureNodes = app.bindings.nodeEntries().length
        await clickScene('default')
        return {
            initialRows,
            fixture,
            fixtureNodes,
            restored: app.activeSceneId === 'default',
            active: app.activeSceneId,
            selected: document.querySelector('#editor-scene-list [data-scene-id="default"]').classList.contains('ed-selected'),
            startupMarkers: document.querySelectorAll('#editor-scene-list .ed-scene-startup').length,
        }
    })()`)
    if (
        opened.initialRows < 2 ||
        !opened.fixture ||
        !opened.restored ||
        opened.fixtureNodes < 1 ||
        opened.active !== 'default' ||
        !opened.selected ||
        opened.startupMarkers !== 1
    ) {
        throw new Error(
            `Editor scene switching failed: ${JSON.stringify(opened)}`
        )
    }

    const result = await evaluate(`(async () => {
        const app = __wheezyEditor.app
        const engine = WheezyEngine
        const [nodeId, authored] = app.bindings.nodeEntries()[0]
        const authoredX = authored.transform.matrix[12]
        await app.setMode('play')
        const initialRuntime = app.runtimeScene
        const object = initialRuntime.bindings.gameObjectByNodeId(nodeId)
        object.transform.matrix[12] = authoredX + 17
        engine.session.set('inventory', ['key'])
        await engine.scenes.change('fixture')
        const fixtureActive = engine.scenes.activeId === 'fixture'
        const inventory = engine.session.get('inventory')
        await engine.scenes.change('default')
        const restoredRuntime = app.runtimeScene
        const restoredX = restoredRuntime.bindings.gameObjectByNodeId(nodeId).transform.matrix[12]
        const reconstructed = restoredRuntime !== initialRuntime
        await engine.saves.save('multi-scene-smoke')
        await engine.scenes.change('fixture')
        await engine.saves.load('multi-scene-smoke')
        const loadedX = app.runtimeScene.bindings.gameObjectByNodeId(nodeId).transform.matrix[12]
        const loadedActive = engine.scenes.activeId
        await app.setMode('edit')
        const editX = app.bindings.gameObjectByNodeId(nodeId).transform.matrix[12]
        return { fixtureActive, inventory, restoredX, authoredX, reconstructed, loadedActive, loadedX, editX }
    })()`)
    if (
        !result.fixtureActive ||
        result.inventory?.[0] !== 'key' ||
        result.restoredX !== result.authoredX + 17 ||
        !result.reconstructed ||
        result.loadedActive !== 'default' ||
        result.loadedX !== result.authoredX + 17 ||
        result.editX !== result.authoredX
    ) {
        throw new Error(`Runtime persistence failed: ${JSON.stringify(result)}`)
    }
    if (issues.length) throw new Error(`Browser issues:\n${issues.join('\n')}`)
    console.log(
        'Multi-scene browser smoke passed: editor switching, transitions, snapshots, IndexedDB save, play/edit isolation'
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
