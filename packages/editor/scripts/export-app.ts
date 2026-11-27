import { exportApp } from './export-core'
import type { ISceneDocument } from '../src/runtime/document/types'

/**
 * CLI export: `bun run editor:export [--scene <project-relative path>]`
 * (default scene: `scenes/default.wheezy.json`). Writes the standalone app
 * under `packages/exports/<name>/`; the same code path as the editor's
 * File menu's Export project action (dev-server `/__export` route).
 */

const args = process.argv.slice(2)
const flag = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
}

const editorDir = `${import.meta.dir}/..`
const scenePath = flag('scene') ?? 'scenes/default.wheezy.json'
const projectDir = `${editorDir}/project`
const sceneFile = Bun.file(`${projectDir}/${scenePath}`)
if (!(await sceneFile.exists())) {
    console.error(`scene document not found: ${projectDir}/${scenePath}`)
    process.exit(1)
}

const document = (await sceneFile.json()) as ISceneDocument
const outRoot = flag('out') ?? `${editorDir}/../exports`
const result = await exportApp(document, projectDir, outRoot)
console.log(
    `exported '${document.meta?.name}' → ${result.dir} (${result.filesWritten} files)\n` +
        `  run it:  bun install && cd ${result.dir} && bun run dev   (http://localhost:6980)\n` +
        `  build:   cd ${result.dir} && bun run build   → dist/`
)
