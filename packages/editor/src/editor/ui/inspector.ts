import {
    EntityTypes,
    type IGameObject,
    type IPropertySchema,
    type IScene,
    PerspectiveCamera,
    type TPropertyValue,
} from '@wheezy/engine'
import { type DocumentBindings, type TComponentJson } from '../../runtime'

/**
 * Inspector panel: property grids generated from the engine's
 * `describe(): IPropertySchema[]` introspection (A8) — the panel never
 * touches component fields directly, so any component that describes itself
 * becomes editable for free. Cards: node header (name + delete), Transform
 * (T/R/S vec3 rows), then one card per present component (camera, lights,
 * rigid body, colliders, animator, character controller), plus an
 * "Add Component" menu for the supported set.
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
    addComponent: (nodeId: string, json: TComponentJson) => void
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
    #handlers: IInspectorHandlers
    #menu?: HTMLElement

    constructor(container: HTMLElement, handlers: IInspectorHandlers) {
        this.#container = container
        this.#handlers = handlers
        document.addEventListener('pointerdown', () => this.#closeMenu())
    }

    show(scene: IScene, bindings: DocumentBindings, nodeId: string | null) {
        this.#closeMenu()
        this.#container.replaceChildren()
        if (!nodeId) {
            this.#container.append(el('div', '(nothing selected)', 'ed-dim'))
            return
        }
        const gameObject = bindings.gameObjectByNodeId(nodeId)
        if (!gameObject) {
            this.#container.append(el('div', '(nothing selected)', 'ed-dim'))
            return
        }

        this.#container.append(this.#buildHeader(nodeId, gameObject))

        const transform = gameObject.getComponent(EntityTypes.transform)
        if (transform) {
            this.#container.append(
                this.#buildCard(nodeId, 'Transform', transform.describe())
            )
        }

        if (gameObject instanceof PerspectiveCamera) {
            this.#container.append(
                this.#buildCard(nodeId, 'Camera', gameObject.describe())
            )
        }

        for (const light of gameObject.getComponents(EntityTypes.light)) {
            const described = light as unknown as {
                describe: () => IPropertySchema[]
                lightType?: string
            }
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    `${described.lightType ?? 'light'} light`,
                    described.describe()
                )
            )
        }

        const body = gameObject.getComponent(EntityTypes.rigidBody)
        if (body) {
            this.#container.append(
                this.#buildCard(nodeId, 'Rigid Body', body.describe())
            )
        }
        const colliders = gameObject.getComponents(EntityTypes.collider)
        colliders.forEach((collider, index) => {
            this.#container.append(
                this.#buildCard(
                    nodeId,
                    colliders.length > 1 ? `Collider ${index}` : 'Collider',
                    collider.describe()
                )
            )
        })

        const animator = gameObject.animator
        if (animator) {
            this.#container.append(
                this.#buildCard(nodeId, 'Animator', animator.describe())
            )
        }

        this.#container.append(this.#buildAddComponent(nodeId, gameObject))
        void scene
    }

    #buildHeader(nodeId: string, gameObject: IGameObject): HTMLElement {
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

        const deleteButton = el('button', 'Delete Node', 'ed-btn ed-danger')
        deleteButton.addEventListener('click', () =>
            this.#handlers.remove(nodeId)
        )
        card.append(deleteButton)
        return card
    }

    #buildCard(
        nodeId: string,
        title: string,
        schemas: IPropertySchema[]
    ): HTMLElement {
        const card = el('div', undefined, 'ed-card')
        card.append(el('div', title, 'ed-card-title'))
        for (const schema of schemas) {
            card.append(this.#buildField(nodeId, title, schema))
        }
        return card
    }

    #buildField(
        nodeId: string,
        componentLabel: string,
        schema: IPropertySchema
    ): HTMLElement {
        const row = el('div', undefined, 'ed-field')
        row.append(el('label', schema.label))
        const commit = (value: TPropertyValue) =>
            this.#handlers.setProperty(nodeId, componentLabel, schema, value)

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
                    commit(values)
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
            input.addEventListener('change', () => commit(input.checked))
            row.append(input)
        } else if (schema.kind === 'select') {
            const input = document.createElement('input')
            input.type = 'text'
            input.value = String(schema.get())
            input.disabled = true // v1 selects (bodyType) are creation-only
            row.append(input)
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
                commit(
                    schema.kind === 'number'
                        ? Number.parseFloat(input.value)
                        : input.value
                )
            })
            row.append(input)
        }
        return row
    }

    #buildAddComponent(nodeId: string, gameObject: IGameObject): HTMLElement {
        const card = el('div', undefined, 'ed-card')
        const button = el('button', '+ Add Component', 'ed-btn')
        button.addEventListener('click', (evt) => {
            evt.stopPropagation()
            this.#toggleMenu(button, nodeId, gameObject)
        })
        card.append(button)
        return card
    }

    #toggleMenu(anchor: HTMLElement, nodeId: string, gameObject: IGameObject) {
        if (this.#menu) {
            this.#closeMenu()
            return
        }
        const menu = el('div', undefined, 'ed-menu')
        const hasBody = !!gameObject.getComponent(EntityTypes.rigidBody)
        const item = (label: string, json: TComponentJson, enabled = true) => {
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
        item(
            'Rigid Body (dynamic)',
            {
                type: 'rigidBody',
                bodyType: 'dynamic',
            },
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

        const rect = anchor.getBoundingClientRect()
        menu.style.position = 'fixed'
        menu.style.left = `${Math.max(8, rect.right - 200)}px`
        menu.style.top = `${rect.bottom + 2}px`
        document.body.append(menu)
        this.#menu = menu
    }

    #closeMenu() {
        this.#menu?.remove()
        this.#menu = undefined
    }
}
