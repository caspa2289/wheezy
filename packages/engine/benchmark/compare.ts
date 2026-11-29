const [beforePath, afterPath] = process.argv.slice(2)
if (!beforePath || !afterPath) {
    throw new Error('Usage: bun compare.ts baseline.json after.json')
}
const before = await Bun.file(beforePath).json()
const after = await Bun.file(afterPath).json()
const byScenario = new Map(
    before.results.map((result: any) => [result.scenario, result])
)
const number = (value: unknown) =>
    typeof value === 'number' ? value : Number.NaN
const percent = (oldValue: number, newValue: number) =>
    Number.isFinite(oldValue) && Number.isFinite(newValue) && oldValue !== 0
        ? `${((newValue / oldValue - 1) * 100).toFixed(1)}%`
        : 'n/a'
const metric = (result: any, name: string, field = 'mean') =>
    number(result?.metrics?.[name]?.[field])

console.log(
    '| Scenario | Frame median ms (before → after) | Δ | Draws/frame | Upload KiB/frame | GPU total ms | Heap after GC MiB |'
)
console.log('|---|---:|---:|---:|---:|---:|---:|')
for (const current of after.results) {
    const old = byScenario.get(current.scenario) as any
    if (!old) continue
    const gpu = (result: any) =>
        [
            'gpu geometry',
            'gpu shadow',
            'gpu culling',
            'gpu lighting',
            'gpu skybox',
            'gpu tonemap',
            'gpu fxaa',
        ].reduce(
            (sum, name) =>
                sum +
                (Number.isFinite(metric(result, name))
                    ? metric(result, name)
                    : 0),
            0
        )
    console.log(
        `| ${current.scenario} | ${old.frame.median.toFixed(2)} → ${current.frame.median.toFixed(2)} | ${percent(old.frame.median, current.frame.median)} | ${old.drawCallsPerFrame.toFixed(0)} → ${current.drawCallsPerFrame.toFixed(0)} | ${(old.uploadBytesPerFrame / 1024).toFixed(1)} → ${(current.uploadBytesPerFrame / 1024).toFixed(1)} | ${gpu(old).toFixed(2)} → ${gpu(current).toFixed(2)} | ${(old.heapAfterGC / 2 ** 20).toFixed(1)} → ${(current.heapAfterGC / 2 ** 20).toFixed(1)} |`
    )
}

console.log(
    '\n| Scenario | Traverse ms | Encode ms | GPU geometry ms | GPU shadow ms | GPU culling ms | GPU lighting ms |'
)
console.log('|---|---:|---:|---:|---:|---:|---:|')
for (const current of after.results) {
    const old = byScenario.get(current.scenario) as any
    if (!old) continue
    const pair = (name: string) =>
        `${metric(old, name).toFixed(3)} → ${metric(current, name).toFixed(3)}`
    console.log(
        `| ${current.scenario} | ${pair('traverse')} | ${pair('encode')} | ${pair('gpu geometry')} | ${pair('gpu shadow')} | ${pair('gpu culling')} | ${pair('gpu lighting')} |`
    )
}
