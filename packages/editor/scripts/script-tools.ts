import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

const scriptClassName = (name: string): string => {
    const words = name
        .trim()
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
    let className = words
        .map((word) => word[0]!.toUpperCase() + word.slice(1))
        .join('')
    if (!className) {
        throw new Error('Script name must contain letters or numbers')
    }
    if (/^[0-9]/.test(className)) {
        className = `Script${className}`
    }
    return className
}

const boilerplate = (className: string) => `import type {
    IGameObject,
    IScene,
    IScriptPropertyDefinition,
} from '@wheezy/engine'

export default class ${className} {
    static properties = {
        speed: {
            kind: 'number',
            default: 1,
            step: 0.1,
        },
    } satisfies Record<string, IScriptPropertyDefinition>

    gameObject!: IGameObject
    scene!: IScene
    speed!: number

    onStart(): void {}

    onUpdate(_dt: number): void {}

    onDestroy(): void {}
}
`

export async function createScript(projectDir: string, name: string) {
    const className = scriptClassName(name)
    const directory = resolve(projectDir, 'scripts')
    await mkdir(directory, { recursive: true })
    const path = resolve(directory, `${className}.ts`)
    await writeFile(path, boilerplate(className), { flag: 'wx' })
    return { assetId: className, path: `scripts/${className}.ts` }
}

function scriptFile(projectDir: string, path: string): string {
    const normalized = path.replaceAll('\\', '/')
    if (
        !normalized.startsWith('scripts/') ||
        !normalized.endsWith('.ts') ||
        normalized.split('/').includes('..')
    ) {
        throw new Error('Only project TypeScript scripts can be opened')
    }
    const root = resolve(projectDir, 'scripts')
    const absolute = resolve(projectDir, normalized)
    if (!absolute.startsWith(root + sep)) {
        throw new Error('Script path leaves the project')
    }
    return absolute
}

export async function openScriptInIde(projectDir: string, path: string) {
    const file = scriptFile(projectDir, path)
    if (!(await Bun.file(file).exists())) {
        throw new Error(`Script not found: ${path}`)
    }
    const executable = process.env.WHEEZY_SCRIPT_EDITOR || 'code'
    const command =
        process.platform === 'win32'
            ? ['cmd.exe', '/c', executable, '-g', file]
            : [executable, '-g', file]
    const child = Bun.spawn(command, {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'pipe',
    })
    const [exitCode, stderr] = await Promise.all([
        child.exited,
        new Response(child.stderr).text(),
    ])
    if (exitCode !== 0) {
        throw new Error(
            `Could not open '${executable}': ${stderr.trim() || `exit ${exitCode}`}`
        )
    }
}
