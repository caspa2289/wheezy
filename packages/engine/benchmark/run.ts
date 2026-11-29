import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import page from './index.html'

const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
        const [key, value = 'true'] = arg.replace(/^--/, '').split('=')
        return [key, value]
    })
)
const label = args.label ?? 'latest'
const frames = Number(args.frames ?? 120)
const warmup = Number(args.warmup ?? 30)
const scenarios = args.scenario
    ? [args.scenario]
    : [
          'geometry',
          'pipeline-albedo',
          'pipeline-default',
          'pipeline-effect',
          'pipeline-effect-toggle',
          'pipeline-effects-4',
          'pipeline-resize',
          'lights',
          'shadows',
          'skinning',
          'morph',
          'scripts',
          'physics',
          'graph',
          'pipeline-variants',
          'pipeline-planning',
          'environment',
      ]
const outputDir = `${import.meta.dir}/results`
const profileDir = `${import.meta.dir}/.chrome-${process.pid}`
await mkdir(outputDir, { recursive: true })

const server = Bun.serve({
    port: 6983,
    routes: { '/': page },
})

class CDP {
    #ws: WebSocket
    #id = 0
    #pending = new Map<
        number,
        { resolve: (value: any) => void; reject: (error: Error) => void }
    >()
    issues: string[] = []

    constructor(url: string) {
        this.#ws = new WebSocket(url)
        this.#ws.onmessage = ({ data }) => {
            const message = JSON.parse(data)
            if (message.id) {
                const pending = this.#pending.get(message.id)
                if (pending) {
                    this.#pending.delete(message.id)
                    if (message.error)
                        pending.reject(new Error(JSON.stringify(message.error)))
                    else pending.resolve(message.result)
                }
                return
            }
            if (message.method === 'Runtime.exceptionThrown') {
                this.issues.push(
                    message.params.exceptionDetails.exception?.description ??
                        message.params.exceptionDetails.text
                )
            } else if (
                message.method === 'Runtime.consoleAPICalled' &&
                ['error', 'warning'].includes(message.params.type)
            ) {
                this.issues.push(
                    message.params.args
                        .map((arg: any) => arg.value ?? arg.description ?? '')
                        .join(' ')
                )
            } else if (
                message.method === 'Log.entryAdded' &&
                ['error', 'warning'].includes(message.params.entry.level) &&
                message.params.entry.source !== 'network'
            ) {
                this.issues.push(message.params.entry.text)
            }
        }
    }

    async open() {
        await new Promise<void>((resolve, reject) => {
            this.#ws.onopen = () => resolve()
            this.#ws.onerror = () => reject(new Error('CDP websocket failed'))
        })
    }

    send(
        method: string,
        params: Record<string, unknown> = {},
        timeout = 180_000
    ): Promise<any> {
        const id = ++this.#id
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id)
                reject(new Error(`CDP timeout: ${method}`))
            }, timeout)
            this.#pending.set(id, {
                resolve: (value) => {
                    clearTimeout(timer)
                    resolve(value)
                },
                reject: (error) => {
                    clearTimeout(timer)
                    reject(error)
                },
            })
            this.#ws.send(JSON.stringify({ id, method, params }))
        })
    }

    close() {
        this.#ws.close()
    }
}

const chromeCandidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((value): value is string => !!value)
const chromePath = chromeCandidates.find(existsSync)
if (!chromePath)
    throw new Error('Set CHROME_PATH to a Chrome/Chromium executable')

const chrome = Bun.spawn(
    [
        chromePath,
        '--headless=new',
        '--remote-debugging-port=9333',
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--enable-unsafe-swiftshader',
        '--enable-precise-memory-info',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--window-size=1280,720',
        'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' }
)

let cdp: CDP | undefined
let browserCdp: CDP | undefined
try {
    let pages: any[] = []
    for (let attempt = 0; attempt < 100; attempt++) {
        try {
            pages = await (
                await fetch('http://localhost:9333/json/list')
            ).json()
            if (pages.some((entry) => entry.type === 'page')) break
        } catch {}
        await Bun.sleep(100)
    }
    const target = pages.find((entry) => entry.type === 'page')
    if (!target) throw new Error('Chrome did not expose a page target')
    cdp = new CDP(target.webSocketDebuggerUrl)
    await cdp.open()
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Page.enable')
    await cdp.send('HeapProfiler.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280,
        height: 720,
        deviceScaleFactor: 1,
        mobile: false,
    })
    await cdp.send('Page.navigate', {
        url: 'http://localhost:6983/?profiler=on',
    })

    for (let attempt = 0; attempt < 300; attempt++) {
        const ready = await cdp.send('Runtime.evaluate', {
            expression: '!!globalThis.__wheezyBenchmark',
            returnByValue: true,
        })
        if (ready.result.value) break
        await Bun.sleep(100)
    }
    await cdp.send('Runtime.evaluate', {
        expression:
            'if (!globalThis.__wheezyBenchmark) throw new Error("Benchmark did not initialize")',
    })

    const results: any[] = []
    for (const scenario of scenarios) {
        const issueStart = cdp.issues.length
        process.stdout.write(`${label} ${scenario} ... `)
        const response = await cdp.send('Runtime.evaluate', {
            expression: `globalThis.__wheezyBenchmark.run(${JSON.stringify(scenario)}, ${frames}, ${warmup})`,
            awaitPromise: true,
            returnByValue: true,
        })
        if (response.exceptionDetails)
            throw new Error(
                response.exceptionDetails.exception?.description ??
                    response.exceptionDetails.text
            )
        const result = response.result.value
        if (
            scenario === 'pipeline-albedo' &&
            (result.drawCallsPerFrame !== 1 ||
                result.computeDispatchesPerFrame !== 0 ||
                !result.metrics['gpu present'] ||
                Object.keys(result.metrics).some((metric) =>
                    ['gpu shadow', 'gpu culling', 'gpu lighting'].includes(
                        metric
                    )
                ))
        ) {
            throw new Error(
                `Albedo pipeline executed excluded work: ${JSON.stringify(result)}`
            )
        }
        if (
            scenario === 'pipeline-effect' &&
            !result.metrics['gpu player-damage-flash']
        ) {
            throw new Error(
                `Custom effect did not execute: ${JSON.stringify(result)}`
            )
        }
        if (
            scenario === 'pipeline-effects-4' &&
            [0, 1, 2, 3].some((index) => !result.metrics[`gpu effect-${index}`])
        ) {
            throw new Error('Not every chained effect produced GPU timings')
        }
        if (args.screenshots === 'true') {
            const shot = await cdp.send('Page.captureScreenshot', {
                format: 'png',
            })
            await writeFile(
                `${outputDir}/${label}-${scenario}.png`,
                Buffer.from(shot.data, 'base64')
            )
        }
        await cdp.send('HeapProfiler.collectGarbage')
        const memory = await cdp.send('Runtime.evaluate', {
            expression: 'globalThis.__wheezyBenchmark.memory()',
            returnByValue: true,
        })
        result.heapAfterGC = memory.result.value
        result.issues = cdp.issues.slice(issueStart)
        if (
            (scenario === 'pipeline-effect' ||
                scenario === 'pipeline-effect-toggle' ||
                scenario === 'pipeline-effects-4' ||
                scenario === 'pipeline-resize') &&
            result.issues.length > 0
        ) {
            throw new Error(
                `Custom effect browser errors: ${result.issues.join('\n---\n')}`
            )
        }
        results.push(result)
        await cdp.send('Runtime.evaluate', {
            expression: 'globalThis.__wheezyBenchmark.finish()',
            awaitPromise: true,
        })
        console.log(
            `${result.frame.median.toFixed(2)} ms median, ${result.drawCallsPerFrame.toFixed(0)} draws, ${result.issues.length} issues`
        )
    }

    const lifecycleResponse = await cdp.send('Runtime.evaluate', {
        expression: 'globalThis.__wheezyBenchmark.lifecycle()',
        awaitPromise: true,
        returnByValue: true,
    })
    if (lifecycleResponse.exceptionDetails) {
        throw new Error(
            lifecycleResponse.exceptionDetails.exception?.description ??
                lifecycleResponse.exceptionDetails.text
        )
    }
    const lifecycle = lifecycleResponse.result.value
    if (
        !lifecycle.disposed ||
        !lifecycle.reinitialized ||
        !lifecycle.rendered ||
        !lifecycle.customPipeline ||
        lifecycle.customStartupTextureBytes >=
            lifecycle.defaultStartupTextureBytes
    ) {
        throw new Error(
            `Lifecycle verification failed: ${JSON.stringify(lifecycle)}`
        )
    }

    const report = {
        label,
        timestamp: new Date().toISOString(),
        viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
        frames,
        warmup,
        results,
        lifecycle,
        issues: cdp.issues,
    }
    await writeFile(
        `${outputDir}/${label}.json`,
        JSON.stringify(report, null, 2)
    )
    console.log(`Wrote ${outputDir}/${label}.json`)

    const version = await (
        await fetch('http://localhost:9333/json/version')
    ).json()
    browserCdp = new CDP(version.webSocketDebuggerUrl)
    await browserCdp.open()
    await browserCdp.send('Browser.close', {}, 5000).catch(() => undefined)
} finally {
    cdp?.close()
    browserCdp?.close()
    await Promise.race([chrome.exited, Bun.sleep(5000)])
    if (chrome.exitCode === null) chrome.kill()
    server.stop(true)
    for (let attempt = 0; attempt < 20; attempt++) {
        try {
            await rm(profileDir, { recursive: true, force: true })
            break
        } catch (error) {
            if (attempt === 19)
                console.warn(`Could not remove ${profileDir}`, error)
            else await Bun.sleep(250)
        }
    }
}
