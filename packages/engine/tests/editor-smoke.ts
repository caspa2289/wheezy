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

    const pipeline = await evaluate(`(() => {
        const renderer = WheezyEngine.renderer
        const initialVariant = renderer.pipeline.geometryVariant
        const toggle = document.querySelector('[data-pipeline-toggle]')
        toggle.click()
        const full = renderer.pipeline.compile().stages.map(stage => stage.id)
        renderer.antiAliasing = 'none'
        const withoutFxaa = renderer.pipeline.compile().stages.map(stage => stage.id)
        renderer.antiAliasing = 'fxaa'
        toggle.click()
        return {
            initialVariant,
            full,
            withoutFxaa,
            restoredVariant: renderer.pipeline.geometryVariant,
            label: toggle.getAttribute('aria-label'),
        }
    })()`)
    if (
        pipeline.exceptionDetails ||
        pipeline.result.value.initialVariant !== 'unlit' ||
        pipeline.result.value.full.join(',') !==
            'geometry,decal,shadow,culling,lighting,skybox,tonemap,fxaa' ||
        pipeline.result.value.withoutFxaa.includes('fxaa') ||
        pipeline.result.value.restoredVariant !== 'unlit' ||
        !pipeline.result.value.label.includes('albedo')
    ) {
        throw new Error(
            `Editor pipeline toggle failed: ${JSON.stringify(pipeline)}`
        )
    }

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

    // decals: material upload from a bitmap, viewport paint onto a document
    // node, the deferred decal pass actually drawing it, document round-trip
    // and undo. The editor defaults to the unlit/albedo pipeline, which has no
    // decal stage, so this switches to full lighting first.
    const decals = await evaluate(`(async () => {
        const editor = globalThis.__wheezyEditor
        const scene = editor.scene
        const renderer = WheezyEngine.renderer
        const toggle = document.querySelector('[data-pipeline-toggle]')
        const wasUnlit = renderer.pipeline.geometryVariant === 'unlit'
        if (wasUnlit) toggle.click()

        // image upload path: a generated bitmap stands in for an imported file
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 4
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#c0392b'
        ctx.fillRect(0, 0, 4, 4)
        const material = await scene.decals.createMaterial({
            baseColor: await createImageBitmap(canvas),
        })
        const uploaded = {
            channels: material.channels,
            textures: [
                material.baseColorTexture,
                material.normalTexture,
                material.metallicRoughnessTexture,
                material.emissionTexture,
            ].every((entry) => !!entry?.view && !!entry?.sampler),
        }

        // paint: click toward the middle of the viewport until a surface is hit
        editor.paintDecals(true)
        const points = [[720, 450], [720, 400], [660, 470], [780, 430], [720, 520]]
        let paintedNodeId = null
        for (const [x, y] of points) {
            await editor.paintDecalAt(x, y)
            const live = scene.decals.decals
            if (live.length > 0) {
                paintedNodeId = editor.bindings.nodeEntries().find(
                    ([, node]) => node === live[0].parent
                )?.[0] ?? null
                break
            }
        }
        editor.paintDecals(false)

        // let frames run so the decal pass encodes (and validates)
        const meshesBefore = scene.meshRenderDataStorage.data.size
        let drawn = 0
        for (let i = 0; i < 30; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve))
            drawn = Math.max(drawn, renderer.decalDrawCount)
        }
        // the decal gizmo is on by default, so its wireframe marker mesh must
        // have been built and rendered alongside the decal itself
        const gizmoMeshes =
            scene.meshRenderDataStorage.data.size - meshesBefore

        // the inspector must render a Decal card: a picker per texture channel
        // plus the component's own numeric schemas
        editor.select(paintedNodeId)
        const inspector = document.querySelector('#editor-inspector-body')
        const decalCard = [...inspector.querySelectorAll('.ed-card')].find(
            (card) =>
                card
                    .querySelector('.ed-card-label')
                    ?.textContent?.trim()
                    .startsWith('Decal')
        )
        const fieldLabels = decalCard
            ? [...decalCard.querySelectorAll('.ed-field > label')].map(
                  (label) => label.textContent.trim()
              )
            : []

        const doc = editor.serialize()
        const node = doc.nodes.find((entry) => entry.id === paintedNodeId)
        const json = (node?.components ?? []).filter(
            (component) => component.type === 'decal'
        )

        await editor.undo()
        const afterUndo = scene.decals.decals.length
        if (wasUnlit) toggle.click()
        return {
            uploaded,
            painted: !!paintedNodeId,
            paintedNodeId,
            drawn,
            gizmoMeshes,
            fieldLabels,
            texturePickers: decalCard
                ? decalCard.querySelectorAll('select').length
                : 0,
            serialized: json.length,
            roll: json[0]?.roll,
            size: json[0]?.size,
            normalLength: json[0]
                ? Math.hypot(...json[0].normal).toFixed(3)
                : null,
            factors: json[0]?.material?.baseColorFactor,
            afterUndo,
            restoredVariant: renderer.pipeline.geometryVariant,
        }
    })()`)
    const decalResult = decals.result.value
    if (
        decals.exceptionDetails ||
        decalResult.uploaded.channels !== 1 ||
        !decalResult.uploaded.textures ||
        !decalResult.painted ||
        decalResult.drawn < 1 ||
        decalResult.gizmoMeshes < 1 ||
        decalResult.texturePickers !== 4 ||
        !['Base Color', 'Normal Map', 'Rough/Metal', 'Emission'].every(
            (label) => decalResult.fieldLabels.includes(label)
        ) ||
        ![
            'Size',
            'Local Position',
            'Local Normal',
            'Roll (°)',
            'Opacity',
        ].every((label) => decalResult.fieldLabels.includes(label)) ||
        decalResult.serialized !== 1 ||
        typeof decalResult.roll !== 'number' ||
        decalResult.normalLength !== '1.000' ||
        decalResult.afterUndo !== 0 ||
        decalResult.restoredVariant !== 'unlit'
    ) {
        throw new Error(`Decal smoke failed: ${JSON.stringify(decals)}`)
    }

    const skybox = await evaluate(`(async () => {
        await __wheezyEditor.app.setSkybox({mode:'color',color:[0.08,0.15,0.25]})
        await __wheezyEditor.app.setSkybox(null)
        return true
    })()`)
    if (skybox.exceptionDetails)
        throw new Error(skybox.exceptionDetails.exception?.description)
    const modes = await evaluate(`(async () => {
        await __wheezyEditor.setMode('play')
        const playPipeline = WheezyEngine.renderer.pipeline.geometryVariant
        WheezyEngine.renderer.pipeline.setEnabled('skybox', false)
        const play = __wheezyEditor.mode() === 'play' && !!__wheezyEditor.runtime()
        await __wheezyEditor.setMode('edit')
        const editPipeline = WheezyEngine.renderer.pipeline.geometryVariant
        await __wheezyEditor.setMode('play')
        const runtimeSettingRetained =
            !WheezyEngine.renderer.pipeline.isEnabled('skybox')
        await __wheezyEditor.setMode('edit')
        return {
            play,
            playPipeline,
            editPipeline,
            runtimeSettingRetained,
            edit: __wheezyEditor.mode() === 'edit' && !__wheezyEditor.runtime(),
        }
    })()`)
    if (
        !modes.result.value?.play ||
        !modes.result.value?.edit ||
        modes.result.value.playPipeline !== 'deferred' ||
        modes.result.value.editPipeline !== 'unlit' ||
        !modes.result.value.runtimeSettingRetained
    )
        throw new Error(`Play/edit transition failed: ${JSON.stringify(modes)}`)
    const imageCapture = await evaluate(`(async () => {
        const canvas = WheezyEngine.renderer.context.canvas
        const previous = { width: canvas.width, height: canvas.height }
        const blob = await WheezyEngine.captureImage({ width: 2560, height: 1440 })
        const bitmap = await createImageBitmap(blob)
        const inspection = document.createElement('canvas')
        inspection.width = bitmap.width
        inspection.height = bitmap.height
        const context = inspection.getContext('2d')
        context.drawImage(bitmap, 0, 0)
        const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data
        let minimum = 255
        let maximum = 0
        let opaque = true
        for (let i = 0; i < pixels.length; i += 400) {
            const luma = pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722
            minimum = Math.min(minimum, luma)
            maximum = Math.max(maximum, luma)
            opaque = opaque && pixels[i + 3] === 255
        }
        bitmap.close()
        return {
            type: blob.type,
            width: inspection.width,
            height: inspection.height,
            restored: canvas.width === previous.width && canvas.height === previous.height,
            nonBlank: maximum - minimum > 40,
            opaque,
        }
    })()`)
    if (
        imageCapture.exceptionDetails ||
        imageCapture.result.value?.type !== 'image/png' ||
        imageCapture.result.value?.width !== 2560 ||
        imageCapture.result.value?.height !== 1440 ||
        !imageCapture.result.value?.restored ||
        !imageCapture.result.value?.nonBlank ||
        !imageCapture.result.value?.opaque
    ) {
        throw new Error(`Image capture failed: ${JSON.stringify(imageCapture)}`)
    }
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
                pipeline: pipeline.result.value,
                duplicateModels: duplicate.result.value,
                skyboxChanges: true,
                playEdit: true,
                imageCapture: imageCapture.result.value,
                issues,
            },
            null,
            2
        )
    )
    if (issues.length)
        throw new Error(`Browser issues:\n${issues.join('\n---\n')}`)
    console.log(
        'Editor smoke passed: default scene, duplicate GLB, decal paint/draw/serialize/undo, skybox changes, play/edit, 2560x1440 offscreen capture, zero issues'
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
