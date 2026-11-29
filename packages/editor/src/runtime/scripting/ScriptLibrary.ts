import {
    type IScriptDefinition,
    type IScriptPropertyDefinition,
    type TScriptPropertyValue,
} from '@wheezy/engine'
import { type IScriptAssetJson } from '../document/types'

export interface IScriptModule {
    default?: unknown
}

export type TScriptModuleLoader = (
    assetId: string,
    asset: IScriptAssetJson
) => Promise<IScriptModule>

const PROPERTY_KINDS = new Set([
    'number',
    'boolean',
    'string',
    'vec3',
    'select',
    'node',
])

export class ScriptLibrary {
    #definitions = new Map<string, Promise<IScriptDefinition>>()
    #revision = 0
    #moduleLoader?: TScriptModuleLoader

    constructor(moduleLoader?: TScriptModuleLoader) {
        this.#moduleLoader = moduleLoader
    }

    load(
        assetId: string,
        asset: IScriptAssetJson,
        assetBase: string
    ): Promise<IScriptDefinition> {
        if (!asset.path.startsWith('scripts/') || !asset.path.endsWith('.ts')) {
            throw new Error(
                `Script '${asset.path}' must be a TypeScript file under project/scripts`
            )
        }
        const key = `${assetId}:${asset.path}`
        let definition = this.#definitions.get(key)
        if (!definition) {
            const url = `${assetBase}${asset.path}?wheezyScript=${this.#revision}`
            const modulePromise = this.#moduleLoader
                ? this.#moduleLoader(assetId, asset)
                : import(url)
            definition = modulePromise.then((module: IScriptModule) => {
                if (typeof module.default !== 'function') {
                    throw new Error(
                        `Script '${asset.path}' must default-export a behavior class`
                    )
                }
                const script = module.default as IScriptDefinition
                this.#validateProperties(asset.path, script.properties)
                return script
            })
            this.#definitions.set(key, definition)
            definition.catch(() => this.#definitions.delete(key))
        }
        return definition
    }

    invalidate() {
        this.#revision++
        this.#definitions.clear()
    }

    #validateProperties(
        path: string,
        properties: IScriptDefinition['properties']
    ) {
        if (properties === undefined) {
            return
        }
        if (typeof properties !== 'object' || properties === null) {
            throw new Error(`Script '${path}' has an invalid properties schema`)
        }
        for (const [key, definition] of Object.entries(properties)) {
            if (
                typeof definition !== 'object' ||
                definition === null ||
                !PROPERTY_KINDS.has(definition.kind)
            ) {
                throw new Error(
                    `Script '${path}' property '${key}' has an invalid kind`
                )
            }
            if (
                definition.kind === 'select' &&
                (!Array.isArray(definition.options) ||
                    definition.options.length === 0)
            ) {
                throw new Error(
                    `Script '${path}' select property '${key}' needs options`
                )
            }
        }
    }
}

export function scriptPropertyDefaults(
    definition: IScriptDefinition
): Record<string, TScriptPropertyValue> {
    const out: Record<string, TScriptPropertyValue> = {}
    for (const [key, property] of Object.entries(definition.properties ?? {})) {
        out[key] = cloneValue(defaultValue(property))
    }
    return out
}

function defaultValue(
    definition: IScriptPropertyDefinition
): TScriptPropertyValue {
    if (definition.default !== undefined) {
        return definition.default
    }
    switch (definition.kind) {
        case 'number':
            return 0
        case 'boolean':
            return false
        case 'string':
        case 'select':
            return definition.options?.[0] ?? ''
        case 'vec3':
            return [0, 0, 0]
        case 'node':
            return null
    }
}

function cloneValue(value: TScriptPropertyValue): TScriptPropertyValue {
    return Array.isArray(value) ? [...value] : value
}
