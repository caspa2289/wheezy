import { exportApp, exportProject, type TProjectDocuments } from './export-core'
import type { ISceneDocument } from '../src/runtime/document/types'
import {
    PROJECT_FILE,
    normalizeProjectDocument,
    type IProjectDocument,
} from '../src/runtime/project/types'

/** CLI export: `bun run editor:export [--scene <path>] [--out <directory>]`. */

const args = process.argv.slice(2)
const flag = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`)
    return index >= 0 ? args[index + 1] : undefined
}

const editorDir = `${import.meta.dir}/..`
const projectDir = `${editorDir}/project`
const outRoot = flag('out') ?? `${editorDir}/../exports`
const sceneFlag = flag('scene')
const projectFile = Bun.file(`${projectDir}/${PROJECT_FILE}`)

if (!sceneFlag && (await projectFile.exists())) {
    const project = normalizeProjectDocument(
        (await projectFile.json()) as IProjectDocument
    )
    const documents: TProjectDocuments = {}
    for (const scene of project.scenes) {
        const file = Bun.file(`${projectDir}/${scene.path}`)
        if (!(await file.exists())) {
            throw new Error(`Scene document not found: ${scene.path}`)
        }
        documents[scene.id] = (await file.json()) as ISceneDocument
    }
    const result = await exportProject(project, documents, projectDir, outRoot)
    console.log(
        `exported project '${project.id}' (${project.scenes.length} scenes) → ${result.dir}\n` +
            `  run it:  bun install && cd ${result.dir} && bun run dev\n` +
            `  build:   cd ${result.dir} && bun run build   → dist/`
    )
} else {
    const scenePath = sceneFlag ?? 'scenes/default.wheezy.json'
    const sceneFile = Bun.file(`${projectDir}/${scenePath}`)
    if (!(await sceneFile.exists())) {
        console.error(`scene document not found: ${projectDir}/${scenePath}`)
        process.exit(1)
    }
    const document = (await sceneFile.json()) as ISceneDocument
    const result = await exportApp(document, projectDir, outRoot)
    console.log(
        `exported '${document.meta?.name}' → ${result.dir} (${result.filesWritten} files)`
    )
}
