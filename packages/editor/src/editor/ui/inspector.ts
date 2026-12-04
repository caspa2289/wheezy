import {
    EntityTypes,
    type ICollider,
    type IGameObject,
    type IMesh,
    type IPropertySchema,
    type IScene,
    PerspectiveCamera,
    renderer,
    type TPropertyValue,
} from '@wheezy/engine'
import { vec3, vec4, type Vec3 } from 'wgpu-matrix'
import {
    type DocumentBindings,
    DECAL_TEXTURE_CHANNELS,
    type IAnimatorComponentJson,
    type IColliderComponentJson,
    type IDecalComponentJson,
    type TColliderShapeJson,
    type TComponentJson,
    type TDecalTextureChannel,
    type TSkyboxFace,
    type TSkyboxJson,
} from '../../runtime'
import { type TComponentTarget } from '../commands/operations'
import { computeNodeAabb } from '../picking/PickProxies'
import { SCENE_SELECTION } from './hierarchy'
import { icon, type EditorIcon } from './icons'
import { positionMenu } from './menu'

const isDecalChannel = (key: string): key is TDecalTextureChannel =>
    (DECAL_TEXTURE_CHANNELS as readonly string[]).includes(key)

/**
 * Document defaults for a newly added decal: a 0.5 × 0.5 box 0.2 deep facing
 * the node's local +Z, so it is immediately visible on the node and its maps
 * can be assigned in the inspector afterwards. Shared with the viewport paint
 * tool, which overrides position/normal/roll from the surface it hit.
 */
export function defaultDecalJson(baseColor?: string): IDecalComponentJson {
    return {
        type: 'decal',
        material: baseColor ? { baseColor } : {},
        position: [0, 0, 0],
        normal: [0, 0, 1],
        roll: 0,
        size: [0.5, 0.5, 0.2],
        opacity: 1,
        angleFade: 75,
    }
}

/**
 * Inspector panel: property grids generated from the engine's
 * `describe(): IPropertySchema[]` introspection (A8) — the panel never
 * touches component fields directly, so any component that describes itself
 * becomes editable for free. Cards: node header (name + delete), Transform
 * (T/R/S vec3 rows), then one card per present component (camera, lights,
 * audio, rigid body, colliders, decals, animator, character controller), plus
 * an scripts, plus an "Add Component" menu for the supported set.
 */

export interface IInspectorHandlers {
    rename: (nodeId: string, name: string) => void
    remove: (nodeId: string) => void
    setProperty: (
        nodeId: string,
        componentLabel: string,
        schema: IPropertySchema,
        value: TPropertyValue
    ) => void
    addComponent: (
        nodeId: string,
        json: TComponentJson | TComponentJson[]
    ) => void
    removeComponent: (nodeId: string, target: TComponentTarget) => void
    setAudioAsset: (
        nodeId: string,
        sourceIndex: number,
        assetId: string | null
    ) => void
    /** swaps one image asset on a decal's material channel */
    setDecalAsset: (
        nodeId: string,
        decalIndex: number,
        channel: TDecalTextureChannel,
        assetId: string | null
    ) => void
    setSkybox: (skybox: TSkyboxJson | null) => Promise<void>
    uploadSkyboxFace: (face: TSkyboxFace) => Promise<void>
    openScript: (assetId: string) => void
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string,
    className?: string
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag)
    if (text !== undefined) {
        node.textContent = text
    }
    if (className) {
        node.className = className
    }
    return node
}

export class InspectorPanel {
    #container: HTMLElement
    #actions: HTMLElement
    #handlers: IInspectorHandlers
    #menu?: HTMLElement
    #menuAnchor?: HTMLElement
    /**
     * Single-animator preview ticker: edit mode keeps `scene.animations`
     * frozen, so Play drives ONLY the selected node's animator through a
     * requestAnimationFrame loop — every other animator stays put. Stopped
     * on Stop and whenever the inspector re-renders (selection change).
     */
    #preview?: { raf: number; last: number }

    constructor(container: HTMLElement, handlers: IInspectorHandlers) {
        this.#container = container
        this.#actions = container.ownerDocument.getElementById(
            'editor-inspector-actions'
        )!
        this.#handlers = handlers
        // close on an outside press — but NOT on presses inside the menu or
        // on its anchor: pointerdown fires before click, so closing on those
        // would strip the menu before the item's click handler can run
        this.#container.ownerDocument.addEventListener('pointerdown', (evt) => {
            if (!this.#menu) {
                return
            }
            const target = evt.target as Node
            if (
                this.#menu.contains(target) ||
                this.#menuAnchor?.contains(target)
            ) {
                return
            }
            this.#closeMenu()
        })
    }

    show(scene: IScene, bindings: DocumentBindings, nodeId: string | null) {
        this.#closeMenu()
        this.#stopPreview()
        this.#container.replaceChildren()
        this.#actions.replaceChildren()
        if (!nodeId) {
            this.#container.append(el('div', '(nothing selected)', 'ed-dim'))
            return
        }
        const gameObject = bindings.gameObjectByNodeId(nodeId)
        if (!gameObject) {
            this.#container.append(el('div', '(nothing selected)', 'ed-dim'))
            return
        }

        this.#container.append(
            this.#buildHeader(nodeId, gameObject, scene, bindings)
        )

        const transform = gameObject.getComponent(EntityTypes.transform)
        if (transform) {
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    'Transform',
                    transform.describe(),
                    undefined,
                    undefined,
                    undefined,
                    'transform'
                )
            )
        }

        if (gameObject instanceof PerspectiveCamera) {
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    'Camera',
                    gameObject.describe(),
                    undefined,
                    undefined,
                    undefined,
                    'camera'
                )
            )
        }

        // mesh + material properties (primitives carry their own mesh; model
        // nodes carry a subtree of uploaded meshes)
        const primitive = bindings.settingOf(gameObject.id, 'primitive') as
            { kind?: string } | undefined
        const modelAsset = bindings.modelAssetOf(gameObject.id)
        const meshes = this.#collectMeshes(scene, bindings, gameObject)
        const titleCounts = new Map<string, number>()
        meshes.forEach(({ owner, mesh }, index) => {
            const schemas: IPropertySchema[] = []
            if (index === 0) {
                if (primitive?.kind) {
                    schemas.push({
                        key: 'kind',
                        label: 'Kind',
                        kind: 'string',
                        get: () => primitive.kind!,
                    })
                } else if (modelAsset !== undefined) {
                    schemas.push({
                        key: 'asset',
                        label: 'Asset',
                        kind: 'string',
                        get: () => modelAsset,
                    })
                }
            }
            schemas.push(...this.#meshSchemas(scene, mesh))
            // card title: the primitive kind or the glTF material name —
            // node names ("Object_7") are noise; index only as a last resort
            let title = primitive?.kind
                ? `Mesh (${primitive.kind})`
                : mesh.material.name &&
                    mesh.material.name !== 'wheezy-primitive'
                  ? `Mesh (${mesh.material.name})`
                  : meshes.length > 1
                    ? `Mesh ${index} (${owner.name})`
                    : 'Mesh'
            const seen = titleCounts.get(title) ?? 0
            titleCounts.set(title, seen + 1)
            if (seen > 0) {
                title = `${title} ${seen + 1}`
            }
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    title,
                    schemas,
                    undefined,
                    // primitive meshes are removable (they are editor-authored
                    // components); model meshes belong to the asset
                    index === 0 && primitive?.kind
                        ? () =>
                              this.#handlers.removeComponent(nodeId, {
                                  kind: 'primitive',
                              })
                        : undefined,
                    undefined,
                    'model'
                )
            )
        })

        const lights = gameObject.getComponents(EntityTypes.light)
        lights.forEach((light, lightIndex) => {
            const described = light as unknown as {
                describe: () => IPropertySchema[]
                lightType?: string
            }
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    `${described.lightType ?? 'light'} light`,
                    described.describe(),
                    undefined,
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'light',
                            index: lightIndex,
                        }),
                    undefined,
                    'light'
                )
            )
        })

        const listener = gameObject.getComponent(EntityTypes.audioListener)
        if (listener) {
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    'Audio Listener',
                    listener.describe(),
                    undefined,
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'audioListener',
                        }),
                    undefined,
                    'audio'
                )
            )
        }
        const audioSources = gameObject.getComponents(EntityTypes.audioSource)
        audioSources.forEach((source, sourceIndex) => {
            const audioAssetIds = [...bindings.assets.entries()]
                .filter(([, asset]) => asset.kind === 'audio')
                .map(([assetId]) => assetId)
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    `Audio Source ${sourceIndex + 1}`,
                    [
                        {
                            key: 'asset',
                            label: 'Audio Asset',
                            kind: 'select',
                            options: ['', ...audioAssetIds],
                            get: () => bindings.audioAssetOf(source.id) ?? null,
                        },
                        {
                            key: 'state',
                            label: 'Playback State',
                            kind: 'string',
                            get: () => source.state,
                        },
                        ...source.describe(),
                    ],
                    (schema, value) => {
                        if (schema.key === 'asset') {
                            this.#handlers.setAudioAsset(
                                nodeId,
                                sourceIndex,
                                value ? String(value) : null
                            )
                        } else {
                            this.#handlers.setProperty(
                                nodeId,
                                `Audio Source ${sourceIndex + 1}`,
                                schema,
                                value
                            )
                        }
                    },
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'audioSource',
                            index: sourceIndex,
                        }),
                    undefined,
                    'audio'
                )
            )
        })

        const body = gameObject.getComponent(EntityTypes.rigidBody)
        if (body) {
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    'Rigid Body',
                    body.describe(),
                    undefined,
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'rigidBody',
                        }),
                    undefined,
                    'rigid-body'
                )
            )
        }
        const colliders = gameObject.getComponents(EntityTypes.collider)
        const fitHalf = this.#fitHalfExtents(scene, bindings, gameObject)
        colliders.forEach((collider, index) => {
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    colliders.length > 1 ? `Collider ${index}` : 'Collider',
                    fitHalf
                        ? this.#fitColliderSchemas(collider, fitHalf)
                        : collider.describe(),
                    undefined,
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'collider',
                            index,
                        }),
                    undefined,
                    'collider'
                )
            )
        })

        // decals: one card each (a node may carry any number), with an image
        // asset picker per texture channel on top of the component's own
        // numeric schemas — the live material holds GPU textures, so the
        // asset ids come from the bindings
        const decals = gameObject.getComponents(EntityTypes.decal)
        const imageAssetIds = [...bindings.assets.entries()]
            .filter(([, asset]) => asset.kind === 'image')
            .map(([assetId]) => assetId)
        decals.forEach((decal, decalIndex) => {
            const refs = bindings.decalAssetsOf(decal.id) ?? {}
            const title =
                decals.length > 1 ? `Decal ${decalIndex + 1}` : 'Decal'
            const channelSchema = (
                channel: TDecalTextureChannel,
                label: string
            ): IPropertySchema => ({
                key: channel,
                label,
                kind: 'select',
                options: ['', ...imageAssetIds],
                get: () => refs[channel] ?? null,
            })
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    title,
                    [
                        channelSchema('baseColor', 'Base Color'),
                        channelSchema('normal', 'Normal Map'),
                        channelSchema('metallicRoughness', 'Rough/Metal'),
                        channelSchema('emission', 'Emission'),
                        ...decal.describe(),
                    ],
                    (schema, value) => {
                        if (isDecalChannel(schema.key)) {
                            this.#handlers.setDecalAsset(
                                nodeId,
                                decalIndex,
                                schema.key,
                                value ? String(value) : null
                            )
                        } else {
                            this.#handlers.setProperty(
                                nodeId,
                                title,
                                schema,
                                value
                            )
                        }
                    },
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'decal',
                            index: decalIndex,
                        }),
                    undefined,
                    'decal'
                )
            )
        })

        // animation: the document's animator setting (defaultClip/loop/speed)
        // is the editable source of truth; the live animator may sit on the
        // model subtree's root rather than the node itself
        const animator =
            bindings.modelRootOf(gameObject.id)?.animator ?? gameObject.animator
        const animatorSetting = bindings.settingOf(
            gameObject.id,
            'animator'
        ) as IAnimatorComponentJson | undefined
        if (animator || animatorSetting) {
            this.#container.append(
                this.#buildAnimationCard(
                    bindings,
                    nodeId,
                    gameObject,
                    animator,
                    animatorSetting
                )
            )
        }

        const scripts = gameObject.getComponents(EntityTypes.script)
        scripts.forEach((script, index) => {
            const schemas = script.describe().map((schema) =>
                schema.kind === 'node'
                    ? {
                          ...schema,
                          options: bindings.nodeEntries().map(([id]) => id),
                      }
                    : schema
            )
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    `Script (${script.asset || script.definition.name || index + 1})`,
                    schemas,
                    undefined,
                    () =>
                        this.#handlers.removeComponent(nodeId, {
                            kind: 'script',
                            index,
                        }),
                    script.asset
                        ? () => this.#handlers.openScript(script.asset!)
                        : undefined,
                    'script'
                )
            )
        })

        this.#actions.append(
            this.#buildAddComponent(nodeId, gameObject, scene, bindings)
        )
        void scene
    }

    /** the Scene pseudo-node's inspector: the document environment block */
    showScene(bindings: DocumentBindings) {
        this.#closeMenu()
        this.#stopPreview()
        this.#container.replaceChildren()
        this.#actions.replaceChildren()
        const card = el('div', undefined, 'ed-card')
        card.append(el('div', 'Scene', 'ed-card-title'))
        const row = el('div', undefined, 'ed-field')
        row.append(el('label', 'Name'))
        const name = document.createElement('input')
        name.type = 'text'
        name.value = 'Environment'
        name.disabled = true
        row.append(name)
        card.append(row)
        this.#container.append(card)

        const ambientColor: IPropertySchema = {
            key: 'ambientColor',
            label: 'Ambient',
            kind: 'color',
            get: () => vec3.clone(renderer.ambientLightColor as Vec3),
            set: (value) => {
                const c = value as Vec3
                renderer.ambientLightColor = vec3.create(
                    c[0]!,
                    c[1]!,
                    c[2]!
                ) as Vec3
            },
        }
        const ambientIntensity: IPropertySchema = {
            key: 'ambientIntensity',
            label: 'Ambient Int.',
            kind: 'number',
            min: 0,
            step: 0.05,
            get: () => renderer.ambientLightIntensity,
            set: (value) => {
                renderer.ambientLightIntensity = value as number
            },
        }
        const exposure: IPropertySchema = {
            key: 'exposure',
            label: 'Exposure',
            kind: 'number',
            min: 0,
            step: 0.05,
            get: () => renderer.exposure,
            set: (value) => {
                renderer.exposure = value as number
            },
        }
        const antiAliasing: IPropertySchema = {
            key: 'antiAliasing',
            label: 'Anti-aliasing',
            kind: 'select',
            options: ['fxaa', 'none'],
            get: () => renderer.antiAliasing,
            set: (value) => {
                renderer.antiAliasing = value as 'fxaa' | 'none'
            },
        }
        this.#container.append(
            this.#buildCard(
                SCENE_SELECTION,
                'Environment',
                [ambientColor, ambientIntensity, exposure, antiAliasing],
                (schema, value) =>
                    this.#handlers.setProperty(
                        SCENE_SELECTION,
                        'Environment',
                        schema,
                        value
                    )
            )
        )
        this.#container.append(this.#buildSkyboxCard(bindings))
    }

    #buildSkyboxCard(bindings: DocumentBindings): HTMLElement {
        const card = el('div', undefined, 'ed-card')
        const title = el('div', undefined, 'ed-card-title')
        const label = el('span', 'Skybox', 'ed-card-label')
        label.prepend(icon('view'))
        title.append(label)
        card.append(title)

        const current = bindings.skybox
        const mode = current ? (current.mode ?? 'cubemap') : 'color'
        const apply = (skybox: TSkyboxJson | null) => {
            void this.#handlers
                .setSkybox(skybox)
                .catch(() => {})
                .finally(() => this.showScene(bindings))
        }
        const modeSchema: IPropertySchema = {
            key: 'skyboxMode',
            label: 'Mode',
            kind: 'select',
            options: ['color', 'gradient', 'cubemap'],
            get: () => mode,
        }
        card.append(
            this.#buildField(
                SCENE_SELECTION,
                'Skybox',
                modeSchema,
                (_schema, value) => {
                    if (value === 'color') {
                        apply({
                            mode: 'color',
                            color:
                                current?.mode === 'color'
                                    ? current.color
                                    : [0.3, 0.3, 0.3],
                        })
                    } else if (value === 'gradient') {
                        apply({
                            mode: 'gradient',
                            topColor:
                                current?.mode === 'gradient'
                                    ? current.topColor
                                    : [0.2, 0.4, 0.8],
                            bottomColor:
                                current?.mode === 'gradient'
                                    ? current.bottomColor
                                    : [0.8, 0.6, 0.4],
                        })
                    } else {
                        const firstAsset = [...bindings.assets].find(
                            ([, asset]) => asset.kind === 'cubemap'
                        )?.[0]
                        apply({
                            mode: 'cubemap',
                            asset:
                                current?.mode === 'cubemap'
                                    ? current.asset
                                    : firstAsset,
                        })
                    }
                }
            )
        )

        if (mode === 'color') {
            const color: [number, number, number] =
                current?.mode === 'color' ? current.color : [0.3, 0.3, 0.3]
            card.append(
                this.#skyboxColorField('Color', color, (value) =>
                    apply({ mode: 'color', color: value })
                )
            )
        } else if (mode === 'gradient') {
            const topColor: [number, number, number] =
                current?.mode === 'gradient'
                    ? current.topColor
                    : [0.2, 0.4, 0.8]
            const bottomColor: [number, number, number] =
                current?.mode === 'gradient'
                    ? current.bottomColor
                    : [0.8, 0.6, 0.4]
            card.append(
                this.#skyboxColorField('Top', topColor, (value) =>
                    apply({
                        mode: 'gradient',
                        topColor: value,
                        bottomColor,
                    })
                ),
                this.#skyboxColorField('Bottom', bottomColor, (value) =>
                    apply({
                        mode: 'gradient',
                        topColor,
                        bottomColor: value,
                    })
                )
            )
        } else {
            const assetIds = [...bindings.assets]
                .filter(([, asset]) => asset.kind === 'cubemap')
                .map(([assetId]) => assetId)
            const assetSchema: IPropertySchema = {
                key: 'skyboxAsset',
                label: 'Cubemap',
                kind: 'select',
                options: ['', ...assetIds],
                get: () =>
                    current?.mode === 'cubemap' ? (current.asset ?? '') : '',
            }
            card.append(
                this.#buildField(
                    SCENE_SELECTION,
                    'Skybox',
                    assetSchema,
                    (_schema, value) =>
                        apply({
                            mode: 'cubemap',
                            asset: value ? String(value) : undefined,
                        })
                )
            )
            const uploadRow = el('div', undefined, 'ed-field')
            uploadRow.append(el('label', 'Upload'))
            const faces = el('div', undefined, 'ed-skybox-faces')
            for (const face of ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const) {
                const upload = el('button', face, 'ed-btn')
                upload.title = `Upload ${face} cubemap face`
                upload.addEventListener('click', () => {
                    void this.#handlers
                        .uploadSkyboxFace(face)
                        .catch(() => {})
                        .finally(() => this.showScene(bindings))
                })
                faces.append(upload)
            }
            uploadRow.append(faces)
            card.append(uploadRow)
        }
        return card
    }

    #skyboxColorField(
        label: string,
        value: ArrayLike<number>,
        onChange: (value: [number, number, number]) => void
    ): HTMLElement {
        const row = el('div', undefined, 'ed-field')
        row.append(el('label', label))
        const input = document.createElement('input')
        input.type = 'color'
        input.className = 'ed-color-input'
        input.value = `#${[0, 1, 2]
            .map((channel) =>
                Math.round(Math.min(1, Math.max(0, value[channel] ?? 0)) * 255)
                    .toString(16)
                    .padStart(2, '0')
            )
            .join('')}`
        input.addEventListener('change', () => {
            const hex = input.value.slice(1)
            onChange(
                [0, 2, 4].map(
                    (offset) =>
                        Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
                ) as [number, number, number]
            )
        })
        row.append(input)
        return row
    }

    #buildHeader(
        nodeId: string,
        gameObject: IGameObject,
        scene: IScene,
        bindings: DocumentBindings
    ): HTMLElement {
        const card = el('div', undefined, 'ed-card')
        card.append(el('div', 'Node', 'ed-card-title'))
        const nameInput = document.createElement('input')
        nameInput.type = 'text'
        nameInput.value = gameObject.name
        nameInput.className = 'ed-input'
        nameInput.addEventListener('keydown', (evt) => evt.stopPropagation())
        nameInput.addEventListener('change', () => {
            const next = nameInput.value.trim()
            if (next && next !== gameObject.name) {
                this.#handlers.rename(nodeId, next)
            }
        })
        const nameRow = el('div', undefined, 'ed-field')
        nameRow.append(el('label', 'Name'), nameInput)
        card.append(nameRow)

        const buttons = el('div', undefined, 'ed-field')
        const deleteButton = el('button', 'Delete Node', 'ed-btn ed-danger')
        deleteButton.addEventListener('click', () =>
            this.#handlers.remove(nodeId)
        )
        buttons.append(deleteButton)
        card.append(buttons)
        return card
    }

    #buildCard(
        nodeId: string,
        title: string,
        schemas: IPropertySchema[],
        commit?: (schema: IPropertySchema, value: TPropertyValue) => void,
        onRemove?: () => void,
        onOpen?: () => void,
        iconName?: EditorIcon
    ): HTMLElement {
        const card = el('div', undefined, 'ed-card')
        const titleRow = el('div', undefined, 'ed-card-title')
        const label = el('span', title, 'ed-card-label')
        if (iconName) {
            label.prepend(icon(iconName))
        }
        titleRow.append(label)
        if (onOpen) {
            const open = el('button', 'Open in IDE', 'ed-btn')
            open.title = `open the source file for ${title}`
            open.addEventListener('click', (evt) => {
                evt.stopPropagation()
                onOpen()
            })
            titleRow.append(open)
        }
        if (onRemove) {
            const remove = el('button', '✕', 'ed-card-remove')
            remove.title = `remove ${title}`
            remove.addEventListener('click', (evt) => {
                evt.stopPropagation()
                onRemove()
            })
            titleRow.append(remove)
        }
        card.append(titleRow)
        for (const schema of schemas) {
            card.append(this.#buildField(nodeId, title, schema, commit))
        }
        return card
    }

    #buildField(
        nodeId: string,
        componentLabel: string,
        schema: IPropertySchema,
        commitOverride?: (
            schema: IPropertySchema,
            value: TPropertyValue
        ) => void
    ): HTMLElement {
        const row = el('div', undefined, 'ed-field')
        row.append(el('label', schema.label))
        const commit =
            commitOverride ??
            ((s: IPropertySchema, value: TPropertyValue) =>
                this.#handlers.setProperty(nodeId, componentLabel, s, value))
        const commitSchema = (value: TPropertyValue) => commit(schema, value)

        if (schema.kind === 'vec3' || schema.kind === 'color') {
            const wrap = el('div', undefined, 'ed-vec3')
            const inputs: HTMLInputElement[] = []
            const current = schema.get() as ArrayLike<number>
            for (let axis = 0; axis < 3; axis++) {
                const input = document.createElement('input')
                input.type = 'number'
                input.step = schema.kind === 'color' ? '0.05' : 'any'
                input.value = String(
                    Math.round((current[axis] ?? 0) * 10000) / 10000
                )
                input.disabled = !schema.set
                input.addEventListener('keydown', (evt) =>
                    evt.stopPropagation()
                )
                input.addEventListener('change', () => {
                    if (!schema.set) {
                        return
                    }
                    const values = new Float32Array(3)
                    for (let i = 0; i < 3; i++) {
                        values[i] = Number.parseFloat(inputs[i]!.value) || 0
                    }
                    commitSchema(values)
                })
                inputs.push(input)
                wrap.append(input)
            }
            row.append(wrap)
        } else if (schema.kind === 'boolean') {
            const input = document.createElement('input')
            input.type = 'checkbox'
            input.checked = Boolean(schema.get())
            input.disabled = !schema.set
            input.addEventListener('change', () => commitSchema(input.checked))
            row.append(input)
        } else if (schema.kind === 'node') {
            const select = document.createElement('select')
            for (const option of ['', ...(schema.options ?? [])]) {
                const optionEl = document.createElement('option')
                optionEl.value = option
                optionEl.textContent = option || '(none)'
                select.append(optionEl)
            }
            select.value = String(schema.get() ?? '')
            select.disabled = !schema.set
            select.addEventListener('keydown', (evt) => evt.stopPropagation())
            select.addEventListener('change', () =>
                commitSchema(select.value || null)
            )
            row.append(select)
        } else if (schema.kind === 'select') {
            if ((schema.set || commitOverride) && schema.options) {
                const select = document.createElement('select')
                for (const option of schema.options) {
                    const optionEl = document.createElement('option')
                    optionEl.value = option
                    optionEl.textContent = option || '(none)'
                    select.append(optionEl)
                }
                select.value = String(schema.get() ?? '')
                select.disabled = !(schema.set || commitOverride)
                select.addEventListener('keydown', (evt) =>
                    evt.stopPropagation()
                )
                select.addEventListener('change', () =>
                    commitSchema(select.value)
                )
                row.append(select)
            } else {
                const input = document.createElement('input')
                input.type = 'text'
                input.value = String(schema.get())
                input.disabled = true // read-only selects (bodyType) are creation-only
                row.append(input)
            }
        } else {
            // number / string
            const input = document.createElement('input')
            input.type = schema.kind === 'number' ? 'number' : 'text'
            if (schema.kind === 'number') {
                input.step = String(schema.step ?? 'any')
                if (schema.min !== undefined) {
                    input.min = String(schema.min)
                }
                if (schema.max !== undefined) {
                    input.max = String(schema.max)
                }
            }
            const value = schema.get()
            input.value =
                typeof value === 'number'
                    ? String(Math.round(value * 100000) / 100000)
                    : String(value)
            input.disabled = !schema.set
            input.addEventListener('keydown', (evt) => evt.stopPropagation())
            input.addEventListener('change', () => {
                if (!schema.set) {
                    return
                }
                commitSchema(
                    schema.kind === 'number'
                        ? Number.parseFloat(input.value)
                        : input.value
                )
            })
            row.append(input)
        }
        return row
    }

    /** the node's own mesh (primitives) plus its model subtree's meshes */
    #collectMeshes(
        scene: IScene,
        bindings: DocumentBindings,
        gameObject: IGameObject
    ): Array<{ owner: IGameObject; mesh: IMesh }> {
        const out: Array<{ owner: IGameObject; mesh: IMesh }> = []
        const own = gameObject.getComponent(EntityTypes.mesh) as
            IMesh | undefined
        if (own) {
            out.push({ owner: gameObject, mesh: own })
        }
        const modelRoot = bindings.modelRootOf(gameObject.id)
        if (modelRoot) {
            const walk = (go: IGameObject) => {
                const mesh = go.getComponent(EntityTypes.mesh) as
                    IMesh | undefined
                if (mesh) {
                    out.push({ owner: go, mesh })
                }
                const path = scene.objectManager.getObjectPath(go)
                const content = path
                    ? scene.objectManager.sceneTree.getNodeContentAt(path)
                    : null
                content?.children?.forEach((child) => walk(child.gameObject))
            }
            walk(modelRoot)
        }
        return out
    }

    /**
     * Material property schemas for one mesh. The factor setters REPLACE the
     * factor objects (never mutate in place: when the glTF material omits a
     * factor, the loader aliases the default material's vector object into
     * it — mutating would recolor every aliasing material at once) and
     * re-upload the GPU params buffer (the values are baked at pipeline-build
     * time). Emissive is not editable here: the shaders read the emissive
     * TEXTURE, not the factor.
     */
    #meshSchemas(scene: IScene, mesh: IMesh): IPropertySchema[] {
        const material = mesh.material
        const upload = () => renderer.updateMaterialParams(mesh, scene)
        return [
            {
                key: 'baseColor',
                label: 'Base Color',
                kind: 'color',
                get: () =>
                    vec3.create(
                        material.baseColorFactor[0]!,
                        material.baseColorFactor[1]!,
                        material.baseColorFactor[2]!
                    ),
                set: (value) => {
                    const c = value as Vec3
                    material.baseColorFactor = vec4.create(
                        c[0]!,
                        c[1]!,
                        c[2]!,
                        material.baseColorFactor[3] ?? 1
                    )
                    upload()
                },
            },
            {
                key: 'metallic',
                label: 'Metallic',
                kind: 'number',
                min: 0,
                max: 1,
                step: 0.05,
                get: () => material.metallicFactor,
                set: (value) => {
                    material.metallicFactor = value as number
                    upload()
                },
            },
            {
                key: 'roughness',
                label: 'Roughness',
                kind: 'number',
                min: 0,
                max: 1,
                step: 0.05,
                get: () => material.roughnessFactor,
                set: (value) => {
                    material.roughnessFactor = value as number
                    upload()
                },
            },
        ]
    }

    /**
     * LOCAL-space half extents that hug the node's visuals exactly — the
     * reference for the fit-relative collider fields (value 1 = perfect fit).
     * Mesh-only bounds (existing colliders excluded, no feedback loop),
     * divided back into the node frame by its world scale. Null for meshless
     * nodes — those keep the absolute dimension fields.
     */
    #fitHalfExtents(
        scene: IScene,
        bindings: DocumentBindings,
        gameObject: IGameObject
    ): [number, number, number] | null {
        if (this.#collectMeshes(scene, bindings, gameObject).length === 0) {
            return null
        }
        const aabb = computeNodeAabb(scene, bindings, gameObject, {
            colliders: false,
        })
        const world = scene.objectManager.resolveWorldMatrix(
            gameObject,
            new Float32Array(16)
        )
        const scale = [
            Math.hypot(world[0]!, world[1]!, world[2]!) || 1,
            Math.hypot(world[4]!, world[5]!, world[6]!) || 1,
            Math.hypot(world[8]!, world[9]!, world[10]!) || 1,
        ]
        return [0, 1, 2].map((i) =>
            Math.max((aabb.max[i]! - aabb.min[i]!) / 2 / scale[i]!, 1e-4)
        ) as [number, number, number]
    }

    /**
     * Collider schemas with fit-RELATIVE dimensions: the fields show
     * (dimension / perfect-fit dimension), so 1 hugs the model exactly and 2
     * doubles it. Read-only rows (shape/layers/density) come from the
     * component's own describe().
     */
    #fitColliderSchemas(
        collider: ICollider,
        fit: [number, number, number]
    ): IPropertySchema[] {
        const dimensionKeys = new Set([
            'sizeX',
            'sizeY',
            'sizeZ',
            'radius',
            'height',
        ])
        const described = collider.describe()
        const head = described.filter(
            (schema) => schema.key === 'shape' || !dimensionKeys.has(schema.key)
        )
        const rest = head.filter((schema) => schema.key !== 'shape')
        const shapeSchema = head.find((schema) => schema.key === 'shape')
        const out: IPropertySchema[] = shapeSchema ? [shapeSchema] : []

        const MIN_HALF = 0.0005
        const shape = collider.shape
        if (shape.type === 'box') {
            const axes = ['X', 'Y', 'Z'] as const
            axes.forEach((axis, index) => {
                out.push({
                    key: `size${axis}`,
                    label: `Size ${axis} (fit)`,
                    kind: 'number',
                    min: 0.001,
                    step: 0.1,
                    get: () => {
                        const current = collider.shape
                        return current.type === 'box'
                            ? current.halfExtents[index]! / fit[index]!
                            : 1
                    },
                    set: (value) => {
                        const current = collider.shape
                        if (current.type !== 'box') {
                            return
                        }
                        const halfExtents = vec3.clone(current.halfExtents)
                        halfExtents[index] = Math.max(
                            MIN_HALF,
                            (value as number) * fit[index]!
                        )
                        collider.reshape({ type: 'box', halfExtents })
                    },
                })
            })
        } else if (
            shape.type === 'sphere' ||
            shape.type === 'capsule' ||
            shape.type === 'cylinder'
        ) {
            // round shapes: radius fits the mean horizontal extent, height
            // the vertical one
            const radiusFit = (fit[0]! + fit[2]!) / 2
            out.push({
                key: 'radius',
                label: 'Radius (fit)',
                kind: 'number',
                min: 0.001,
                step: 0.1,
                get: () => {
                    const current = collider.shape
                    return 'radius' in current ? current.radius / radiusFit : 1
                },
                set: (value) => {
                    const current = collider.shape
                    const radius = Math.max(
                        MIN_HALF,
                        (value as number) * radiusFit
                    )
                    if (current.type === 'sphere') {
                        collider.reshape({ type: 'sphere', radius })
                    } else if (current.type === 'capsule') {
                        collider.reshape({
                            type: 'capsule',
                            halfHeight: current.halfHeight,
                            radius,
                        })
                    } else if (current.type === 'cylinder') {
                        collider.reshape({
                            type: 'cylinder',
                            halfHeight: current.halfHeight,
                            radius,
                        })
                    }
                },
            })
            if (shape.type !== 'sphere') {
                out.push({
                    key: 'height',
                    label:
                        shape.type === 'capsule'
                            ? 'Height (cyl., fit)'
                            : 'Height (fit)',
                    kind: 'number',
                    min: 0.001,
                    step: 0.1,
                    get: () => {
                        const current = collider.shape
                        return 'halfHeight' in current
                            ? current.halfHeight / fit[1]!
                            : 1
                    },
                    set: (value) => {
                        const current = collider.shape
                        const halfHeight = Math.max(
                            MIN_HALF,
                            (value as number) * fit[1]!
                        )
                        if (current.type === 'capsule') {
                            collider.reshape({
                                type: 'capsule',
                                halfHeight,
                                radius: current.radius,
                            })
                        } else if (current.type === 'cylinder') {
                            collider.reshape({
                                type: 'cylinder',
                                halfHeight,
                                radius: current.radius,
                            })
                        }
                    },
                })
            }
        }
        out.push(...rest)
        return out
    }

    /**
     * Animation card: the document's animator setting (defaultClip/loop/
     * speed) is the undoable source of truth (bindings settings, serialized
     * by serializeComponents); playback buttons preview ONLY this node's
     * animator via the inspector's own rAF ticker (edit mode keeps the
     * scene's animation system frozen).
     */
    #buildAnimationCard(
        bindings: DocumentBindings,
        nodeId: string,
        gameObject: IGameObject,
        animator: NonNullable<IGameObject['animator']> | undefined,
        setting: IAnimatorComponentJson | undefined
    ): HTMLElement {
        const card = el('div', undefined, 'ed-card')
        const title = el('div', undefined, 'ed-card-title')
        const label = el('span', 'Animation', 'ed-card-label')
        label.prepend(icon('animation'))
        title.append(label)
        card.append(title)

        const getSetting = () =>
            bindings.settingOf(gameObject.id, 'animator') as
                IAnimatorComponentJson | undefined
        const updateSetting = (patch: Partial<IAnimatorComponentJson>) => {
            const current: IAnimatorComponentJson = getSetting() ?? {
                type: 'animator',
                loop: true,
                speed: 1,
            }
            bindings.setSetting(gameObject.id, { ...current, ...patch })
        }
        const replay = () => {
            if (!animator) {
                return
            }
            const current = getSetting()
            if (!current?.defaultClip) {
                this.#stopPreview()
                animator.stop()
                return
            }
            animator.play(current.defaultClip, {
                loop: current.loop ?? true,
                speed: current.speed ?? 1,
                fade: current.fade,
            })
        }

        if (animator) {
            for (const schema of animator.describe()) {
                card.append(this.#buildField(nodeId, 'Animation', schema))
            }
            const clipSchema: IPropertySchema = {
                key: 'defaultClip',
                label: 'Default clip',
                kind: 'select',
                options: ['', ...animator.clips.keys()],
                get: () => getSetting()?.defaultClip ?? '',
                set: (value) => {
                    updateSetting({
                        defaultClip: (value as string) || undefined,
                    })
                    replay()
                },
            }
            card.append(this.#buildField(nodeId, 'Animation', clipSchema))
        } else if (setting) {
            const info: IPropertySchema = {
                key: 'defaultClip',
                label: 'Default clip',
                kind: 'string',
                get: () => setting.defaultClip ?? '(none)',
            }
            card.append(this.#buildField(nodeId, 'Animation', info))
        }
        const loopSchema: IPropertySchema = {
            key: 'loop',
            label: 'Loop',
            kind: 'boolean',
            get: () => getSetting()?.loop ?? true,
            set: (value) => {
                updateSetting({ loop: value as boolean })
                replay()
            },
        }
        const speedSchema: IPropertySchema = {
            key: 'speed',
            label: 'Speed',
            kind: 'number',
            min: 0,
            step: 0.1,
            get: () => getSetting()?.speed ?? 1,
            set: (value) => {
                updateSetting({ speed: value as number })
                replay()
            },
        }
        card.append(this.#buildField(nodeId, 'Animation', loopSchema))
        card.append(this.#buildField(nodeId, 'Animation', speedSchema))

        if (animator) {
            const controls = el('div', undefined, 'ed-field')
            const play = el('button', 'Play', 'ed-btn')
            play.addEventListener('click', () => {
                if (!getSetting()?.defaultClip) {
                    this.#stopPreview()
                    animator.stop()
                    return
                }
                // Animator.play() does NOT clear the paused flag — resume
                // first, and only (re)start a clip when nothing contributes
                animator.resume()
                if (!animator.playing) {
                    replay()
                }
                this.#startPreview(animator)
            })
            const pause = el('button', 'Pause', 'ed-btn')
            pause.addEventListener('click', () => {
                // pause-only (NOT a toggle): Play resumes
                animator.pause()
            })
            const stop = el('button', 'Stop', 'ed-btn')
            stop.addEventListener('click', () => {
                this.#stopPreview()
                animator.stop()
            })
            controls.append(play, pause, stop)
            card.append(controls)
        }
        return card
    }

    /** rAF ticker driving a single animator (dt in seconds, engine convention) */
    #startPreview(animator: NonNullable<IGameObject['animator']>) {
        this.#stopPreview()
        const state = { raf: 0, last: performance.now() }
        this.#preview = state
        const tick = (now: number) => {
            if (this.#preview !== state) {
                return
            }
            const dtSeconds = Math.min(0.1, (now - state.last) / 1000)
            state.last = now
            animator.update(dtSeconds)
            state.raf = requestAnimationFrame(tick)
        }
        state.raf = requestAnimationFrame(tick)
    }

    #stopPreview() {
        if (this.#preview) {
            cancelAnimationFrame(this.#preview.raf)
            this.#preview = undefined
        }
    }

    #buildAddComponent(
        nodeId: string,
        gameObject: IGameObject,
        scene: IScene,
        bindings: DocumentBindings
    ): HTMLElement {
        const button = el('button', '+ Add Component', 'ed-btn')
        button.addEventListener('click', (evt) => {
            evt.stopPropagation()
            this.#toggleMenu(button, nodeId, gameObject, scene, bindings)
        })
        return button
    }

    /**
     * Default collider for the rigid-body menu entry, shaped after the node's
     * primitive kind (or its world AABB for models/empties) so "Add Rigid
     * Body" alone already produces an object that falls AND lands.
     */
    #defaultCollider(
        scene: IScene,
        bindings: DocumentBindings,
        gameObject: IGameObject
    ): IColliderComponentJson {
        const primitive = bindings.settingOf(gameObject.id, 'primitive') as
            { kind?: string } | undefined
        let shape: TColliderShapeJson
        switch (primitive?.kind) {
            case 'cube':
                shape = { type: 'box', halfExtents: [0.5, 0.5, 0.5] }
                break
            case 'sphere':
                shape = { type: 'sphere', radius: 0.5 }
                break
            case 'capsule':
                shape = { type: 'capsule', halfHeight: 0.5, radius: 0.25 }
                break
            case 'plane':
                shape = { type: 'box', halfExtents: [0.5, 0.01, 0.5] }
                break
            default: {
                const aabb = computeNodeAabb(scene, bindings, gameObject, {
                    colliders: false,
                })
                // shape dims are LOCAL — the gizmo multiplies them by the
                // node scale and physics bakes the scale in — so divide the
                // WORLD AABB back into the node frame (exact for scale-only
                // transforms; rotated ancestry keeps the usual AABB inflation)
                const world = scene.objectManager.resolveWorldMatrix(
                    gameObject,
                    new Float32Array(16)
                )
                const scale = [
                    Math.hypot(world[0]!, world[1]!, world[2]!) || 1,
                    Math.hypot(world[4]!, world[5]!, world[6]!) || 1,
                    Math.hypot(world[8]!, world[9]!, world[10]!) || 1,
                ]
                shape = {
                    type: 'box',
                    halfExtents: [0, 1, 2].map((i) =>
                        Math.max(
                            (aabb.max[i]! - aabb.min[i]!) / 2 / scale[i]!,
                            0.05
                        )
                    ) as [number, number, number],
                }
                break
            }
        }
        return {
            type: 'collider',
            shape,
            offset: [0, 0, 0],
            layers: { membership: 1, filter: 0xffff },
        }
    }

    #toggleMenu(
        anchor: HTMLElement,
        nodeId: string,
        gameObject: IGameObject,
        scene: IScene,
        bindings: DocumentBindings
    ) {
        if (this.#menu) {
            this.#closeMenu()
            return
        }
        this.#menuAnchor = anchor
        const menu = el('div', undefined, 'ed-menu')
        const hasBody = !!gameObject.getComponent(EntityTypes.rigidBody)
        const hasCollider =
            gameObject.getComponents(EntityTypes.collider).length > 0
        const item = (
            label: string,
            json: TComponentJson | TComponentJson[],
            enabled = true
        ) => {
            const button = document.createElement('button')
            button.textContent = label
            button.disabled = !enabled
            button.addEventListener('click', (evt) => {
                evt.stopPropagation()
                this.#closeMenu()
                this.#handlers.addComponent(nodeId, json)
            })
            menu.append(button)
        }
        // a rapier body without colliders has zero mass — gravity can't move
        // it — so the body entry auto-adds a fitting default collider (one
        // undoable step)
        const bodyJsons: TComponentJson[] = [
            { type: 'rigidBody', bodyType: 'dynamic' },
        ]
        if (!hasCollider) {
            bodyJsons.push(this.#defaultCollider(scene, bindings, gameObject))
        }
        item(
            hasCollider
                ? 'Rigid Body (dynamic)'
                : 'Rigid Body (dynamic) + Collider',
            bodyJsons.length === 1 ? bodyJsons[0]! : bodyJsons,
            !hasBody
        )
        item(
            'Collider (box 1×1×1)',
            {
                type: 'collider',
                shape: { type: 'box', halfExtents: [0.5, 0.5, 0.5] },
                offset: [0, 0, 0],
                layers: { membership: 1, filter: 0xffff },
            },
            hasBody
        )
        menu.append(el('hr'))
        // a decal with no image is a plain white patch — visible immediately,
        // and its texture slots are assignable in the card afterwards
        item('Decal', defaultDecalJson())
        const imageAssets = [...bindings.assets.entries()].filter(
            ([, asset]) => asset.kind === 'image'
        )
        for (const [assetId] of imageAssets) {
            item(`Decal: ${assetId}`, defaultDecalJson(assetId))
        }
        menu.append(el('hr'))
        item('Point Light', {
            type: 'pointLight',
            color: [1, 1, 1],
            intensity: 1,
            position: [0, 0, 0],
            attenuationConstant: 1,
            attenuationLinear: 0.25,
            attenuationExponential: 0.25,
        })
        item('Spot Light', {
            type: 'spotLight',
            color: [1, 1, 1],
            intensity: 1,
            position: [0, 0, 0],
            direction: [0, -1, 0],
            cutoff: 20,
            attenuationConstant: 1,
            attenuationLinear: 0.002,
            attenuationExponential: 0.002,
        })
        item('Directional Light', {
            type: 'directionalLight',
            color: [1, 1, 1],
            intensity: 1,
            direction: [0, -1, 0],
        })
        menu.append(el('hr'))
        item(
            'Audio Listener',
            { type: 'audioListener', enabled: true },
            !scene.audio.listener
        )
        item('Audio Source', {
            type: 'audioSource',
            enabled: true,
            playOnAwake: true,
            spatial: true,
            loop: false,
            volume: 1,
        })
        const audioAssets = [...bindings.assets.entries()].filter(
            ([, asset]) => asset.kind === 'audio'
        )
        for (const [assetId] of audioAssets) {
            item(`Audio Source: ${assetId}`, {
                type: 'audioSource',
                asset: assetId,
                enabled: true,
                playOnAwake: true,
                spatial: true,
                loop: false,
                volume: 1,
            })
        }
        const scripts = [...bindings.assets.entries()].filter(
            ([, asset]) => asset.kind === 'script'
        )
        if (scripts.length > 0) {
            menu.append(el('hr'))
            for (const [assetId] of scripts) {
                item(`Script: ${assetId}`, {
                    type: 'script',
                    asset: assetId,
                    enabled: true,
                })
            }
        }

        positionMenu(menu, anchor, 200)
        this.#menu = menu
    }

    #closeMenu() {
        this.#menu?.remove()
        this.#menu = undefined
        this.#menuAnchor = undefined
    }
}
