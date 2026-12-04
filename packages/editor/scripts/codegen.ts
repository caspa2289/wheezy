import type {
    IAnimatorComponentJson,
    IAudioListenerComponentJson,
    IAudioSourceComponentJson,
    ICameraComponentJson,
    IColliderComponentJson,
    IDecalComponentJson,
    IDirectionalLightComponentJson,
    IDocumentNode,
    IModelComponentJson,
    IPointLightComponentJson,
    IPrimitiveComponentJson,
    ISceneDocument,
    ISpotLightComponentJson,
    IScriptComponentJson,
    ICharacterControllerComponentJson,
    IRigidBodyComponentJson,
    TColliderShapeJson,
    TComponentJson,
} from '../src/runtime/document/types'

/**
 * The scene-document → TypeScript code generator. Produces the source of a
 * hand-written-style app: one readable `src/main.ts` that builds the scene
 * imperatively with the public `@wheezy/engine` API (no editor runtime, no
 * document JSON at runtime). Gameplay support files the document needs
 * (primitives, CharacterController, scripts) are copied into the export as source by
 * `export-core.ts` based on the `needs*` flags returned here.
 *
 * Semantics mirror `runtime/document/apply.ts` + `components.ts` exactly —
 * same construction order (parents before children, model before animator,
 * rigidBody before collider/controller), same constructor arguments.
 */

export interface IGeneratedApp {
    /** source text for src/main.ts */
    main: string
    needsPrimitives: boolean
    needsCharacterController: boolean
    needsScripts: boolean
}

const CUBEMAP_FACES = ['px', 'nx', 'py', 'ny', 'pz', 'nz']

/** round-trip-stable number formatting for generated literals */
function num(value: number): string {
    if (!Number.isFinite(value)) {
        return '0'
    }
    const rounded = Math.round(value * 1e6) / 1e6
    return Object.is(rounded, -0) ? '0' : String(rounded)
}

function vec3Literal(value: ArrayLike<number>): string {
    return `vec3.create(${num(value[0] ?? 0)}, ${num(value[1] ?? 0)}, ${num(
        value[2] ?? 0
    )})`
}

function matrixLiteral(matrix: ArrayLike<number>): string {
    const values: string[] = []
    for (let i = 0; i < 16; i++) {
        values.push(num(matrix[i] ?? (i % 5 === 0 ? 1 : 0)))
    }
    return `new Float32Array([${values.join(', ')}])`
}

/** single-quoted string literal (generated code style) */
function str(value: string): string {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function tupleLiteral(values: ArrayLike<number>): string {
    const parts: string[] = []
    for (let i = 0; i < values.length; i++) {
        parts.push(num(values[i]!))
    }
    return `[${parts.join(', ')}]`
}

/** node name → unique camelCase identifier */
function makeIdentifierNamer() {
    const used = new Set<string>([
        'scene',
        'documentNodes',
        'frameUpdates',
        'GameScene',
        'createPrimitiveMesh',
        'CharacterController',
        'FPSController',
        'mat4',
        'vec3',
    ])
    return (name: string): string => {
        const words = name
            .replace(/[^a-zA-Z0-9]+/g, ' ')
            .trim()
            .split(' ')
            .filter(Boolean)
        let base =
            words.length === 0
                ? 'node'
                : words
                      .map((word, index) =>
                          index === 0
                              ? word.toLowerCase()
                              : word.charAt(0).toUpperCase() +
                                word.slice(1).toLowerCase()
                      )
                      .join('')
        if (/^[0-9]/.test(base)) {
            base = `n${base}`
        }
        let candidate = base
        let counter = 2
        while (used.has(candidate)) {
            candidate = `${base}${counter++}`
        }
        used.add(candidate)
        return candidate
    }
}

function shapeLiteral(shape: TColliderShapeJson): string {
    switch (shape.type) {
        case 'box':
            return `{ type: 'box', halfExtents: ${vec3Literal(shape.halfExtents)} }`
        case 'sphere':
            return `{ type: 'sphere', radius: ${num(shape.radius)} }`
        case 'capsule':
            return `{ type: 'capsule', halfHeight: ${num(shape.halfHeight)}, radius: ${num(shape.radius)} }`
        case 'cylinder':
            return `{ type: 'cylinder', halfHeight: ${num(shape.halfHeight)}, radius: ${num(shape.radius)} }`
        case 'convexHull':
            return `{ type: 'convexHull', points: new Float32Array(${tupleLiteral(shape.points)}) }`
        case 'trimesh':
            return `{ type: 'trimesh', vertices: new Float32Array(${tupleLiteral(shape.vertices)}), indices: new Uint32Array(${tupleLiteral(shape.indices)}) }`
    }
}

export function generateApp(document: ISceneDocument): IGeneratedApp {
    const name = makeIdentifierNamer()
    const engineImports = new Set<string>(['Scene', 'type IGameObject'])
    let needsWgpuMatrix = false
    let needsVec3 = false
    let needsMat4 = false
    let needsPrimitives = false
    let needsCharacterController = false
    let needsScripts = false
    const scriptImports = new Map<string, { alias: string; path: string }>()
    let activeCameraVar: string | undefined

    const useVec3 = () => {
        needsVec3 = true
        needsWgpuMatrix = true
    }

    // ---------- environment ----------
    const environment = document.environment
    const environmentLines: string[] = []
    if (environment) {
        engineImports.add('renderer')
        if (environment.ambient) {
            environmentLines.push(
                `    renderer.ambientLightColor = vec3.create(${environment.ambient.color
                    .map(num)
                    .join(', ')})`,
                `    renderer.ambientLightIntensity = ${num(environment.ambient.intensity)}`
            )
            needsVec3 = true
            needsWgpuMatrix = true
        }
        if (environment.exposure !== undefined) {
            environmentLines.push(
                `    renderer.exposure = ${num(environment.exposure)}`
            )
        }
        if (environment.antiAliasing) {
            environmentLines.push(
                `    renderer.antiAliasing = '${environment.antiAliasing}'`
            )
        }
        if (environment.skybox) {
            const skybox = environment.skybox
            if (skybox.mode === 'color') {
                engineImports.add('createSolidSkybox')
                useVec3()
                environmentLines.push(
                    `    renderer.setSkyBoxTexture(await createSolidSkybox(vec3.create(${skybox.color.map(num).join(', ')})))`
                )
            } else if (skybox.mode === 'gradient') {
                engineImports.add('createGradientSkybox')
                useVec3()
                environmentLines.push(
                    `    renderer.setSkyBoxTexture(await createGradientSkybox(vec3.create(${skybox.topColor.map(num).join(', ')}), vec3.create(${skybox.bottomColor.map(num).join(', ')})))`
                )
            } else if (skybox.asset) {
                const asset = document.assets?.[skybox.asset]
                if (asset && asset.kind === 'cubemap') {
                    engineImports.add('type TSkyboxBitmaps')
                    environmentLines.push(
                        `    const skyboxFaces = await Promise.all(`,
                        `        ${JSON.stringify(CUBEMAP_FACES)}.map(async (face) => {`,
                        `            const response = await fetch(\`./static/${asset.basePath}_\${face}.\${asset.format}\`)`,
                        `            if (!response.ok) {`,
                        `                throw new Error(\`skybox face load failed (HTTP \${response.status})\`)`,
                        `            }`,
                        `            return createImageBitmap(await response.blob())`,
                        `        })`,
                        `    )`,
                        `    renderer.setSkyBoxTexture(skyboxFaces as TSkyboxBitmaps)`
                    )
                }
            }
        }
    }

    // ---------- nodes ----------
    const nodeLines: string[] = []
    const fpsControllerVars: string[] = []
    const nodeBody = (line: string) => nodeLines.push(`    ${line}`)
    const nodeVars = new Map<string, string>()
    /** model-root variable per node id (animator components reference it) */
    const modelRootVars = new Map<string, string>()
    /** emitted decal-material variable per canonical material JSON */
    const decalMaterialVars = new Map<string, string>()
    /** the node currently being emitted (emitComponent resolves vars via it) */
    let currentNodeId = ''

    for (const nodeJson of document.nodes ?? []) {
        currentNodeId = nodeJson.id
        const varName = name(nodeJson.name)
        nodeVars.set(nodeJson.id, varName)
        const parentVar =
            nodeJson.parent === null
                ? 'scene.root'
                : (nodeVars.get(nodeJson.parent) ?? 'scene.root')

        nodeBody('')
        nodeBody(`// ---------- ${nodeJson.name} ----------`)

        const cameraComponent = nodeJson.components.find(
            (component): component is ICameraComponentJson =>
                component.type === 'camera'
        )
        const isCameraNode = !!cameraComponent
        if (isCameraNode) {
            // camera nodes ARE PerspectiveCamera GameObjects
            const cameraJson = cameraComponent!
            engineImports.add('PerspectiveCamera')
            needsMat4 = true
            needsWgpuMatrix = true
            nodeBody(`const ${varName} = new PerspectiveCamera({`)
            nodeBody(`    canvasWidth: renderer.context.canvas.width,`)
            nodeBody(`    canvasHeight: renderer.context.canvas.height,`)
            nodeBody(`    zNear: ${num(cameraJson.zNear)},`)
            nodeBody(`    zFar: ${num(cameraJson.zFar)},`)
            nodeBody(`})`)
            engineImports.add('renderer')
            nodeBody(`${varName}.name = ${str(nodeJson.name)}`)
            nodeBody(
                `mat4.copy(${matrixLiteral(nodeJson.transform.matrix)}, ${varName}.matrix)`
            )
            nodeBody(`scene.objectManager.addObject(${varName}, ${parentVar})`)
        } else {
            nodeBody(`const ${varName} = new GameObject()`)
            engineImports.add('GameObject')
            nodeBody(`${varName}.name = ${str(nodeJson.name)}`)
            engineImports.add('Transform')
            nodeBody(
                `new Transform(${varName}, ${matrixLiteral(nodeJson.transform.matrix)})`
            )
            nodeBody(`scene.objectManager.addObject(${varName}, ${parentVar})`)
        }
        nodeBody(`documentNodes.set(${str(nodeJson.id)}, ${varName})`)

        for (const component of nodeJson.components) {
            emitComponent(component)
        }
    }

    function emitComponent(component: TComponentJson) {
        const nodeId = currentNodeId
        const varName = nodeVars.get(nodeId)!
        switch (component.type) {
            case 'primitive': {
                needsPrimitives = true
                const json = component as IPrimitiveComponentJson
                if (json.material) {
                    const meshVar = `${varName}Mesh`
                    nodeBody(
                        `const ${meshVar} = createPrimitiveMesh(${varName}, scene, '${json.kind}')`
                    )
                    nodeBody(
                        `${meshVar}.material.baseColorFactor = new Float32Array([${num(json.material.baseColor[0])}, ${num(json.material.baseColor[1])}, ${num(json.material.baseColor[2])}, 1])`
                    )
                    nodeBody(
                        `${meshVar}.material.metallicFactor = ${num(json.material.metallic)}`
                    )
                    nodeBody(
                        `${meshVar}.material.roughnessFactor = ${num(json.material.roughness)}`
                    )
                } else {
                    nodeBody(
                        `createPrimitiveMesh(${varName}, scene, '${json.kind}')`
                    )
                }
                break
            }
            case 'model': {
                const json = component as IModelComponentJson
                const asset = document.assets?.[json.asset]
                if (!asset || asset.kind !== 'glb') {
                    nodeBody(
                        `// model component references unknown asset '${json.asset}' — skipped`
                    )
                    break
                }
                engineImports.add('WheezyGLBLoader')
                const dataVar = `${varName}ModelData`
                const rootVar = `${varName}Root`
                nodeBody(
                    `const ${dataVar} = await WheezyGLBLoader.loadFromUrl('./static/${asset.path}')`
                )
                if (
                    asset.metallicFactor !== undefined ||
                    asset.roughnessFactor !== undefined
                ) {
                    nodeBody(
                        `for (const material of ${dataVar}.materials.values()) {`
                    )
                    if (asset.metallicFactor !== undefined) {
                        nodeBody(
                            `    material.metallicFactor = ${num(asset.metallicFactor)}`
                        )
                    }
                    if (asset.roughnessFactor !== undefined) {
                        nodeBody(
                            `    material.roughnessFactor = ${num(asset.roughnessFactor)}`
                        )
                    }
                    nodeBody(`}`)
                }
                if (json.materials) {
                    for (const [materialId, override] of Object.entries(
                        json.materials
                    )) {
                        nodeBody(`{`)
                        nodeBody(
                            `    const material = ${dataVar}.materials.get(${str(materialId)}) ?? {}`
                        )
                        nodeBody(
                            `    material.baseColorFactor = new Float32Array([${num(override.baseColor[0])}, ${num(override.baseColor[1])}, ${num(override.baseColor[2])}, 1])`
                        )
                        nodeBody(
                            `    material.metallicFactor = ${num(override.metallic)}`
                        )
                        nodeBody(
                            `    material.roughnessFactor = ${num(override.roughness)}`
                        )
                        nodeBody(
                            `    ${dataVar}.materials.set(${str(materialId)}, material)`
                        )
                        nodeBody(`}`)
                    }
                }
                nodeBody(
                    `const ${rootVar} = await scene.uploadModel({ modelData: ${dataVar} })`
                )
                nodeBody(
                    `scene.objectManager.reparentObject(${rootVar}, ${varName})`
                )
                modelRootVars.set(nodeId, rootVar)
                break
            }
            case 'directionalLight': {
                const json = component as IDirectionalLightComponentJson
                engineImports.add('DirectionalLightV2')
                useVec3()
                nodeBody(`scene.directionalLights.push(`)
                nodeBody(`    new DirectionalLightV2({`)
                nodeBody(`        parent: ${varName},`)
                nodeBody(`        color: ${vec3Literal(json.color)},`)
                nodeBody(`        intensity: ${num(json.intensity)},`)
                nodeBody(`        direction: ${vec3Literal(json.direction)},`)
                nodeBody(`    })`)
                nodeBody(`)`)
                break
            }
            case 'pointLight': {
                const json = component as IPointLightComponentJson
                engineImports.add('PointLight')
                useVec3()
                nodeBody(`scene.pointLights.push(`)
                nodeBody(`    new PointLight({`)
                nodeBody(`        parent: ${varName},`)
                nodeBody(`        color: ${vec3Literal(json.color)},`)
                nodeBody(`        intensity: ${num(json.intensity)},`)
                nodeBody(`        position: ${vec3Literal(json.position)},`)
                nodeBody(
                    `        attenuationConstant: ${num(json.attenuationConstant)},`
                )
                nodeBody(
                    `        attenuationLinear: ${num(json.attenuationLinear)},`
                )
                nodeBody(
                    `        attenuationExponential: ${num(json.attenuationExponential)},`
                )
                nodeBody(`    })`)
                nodeBody(`)`)
                break
            }
            case 'spotLight': {
                const json = component as ISpotLightComponentJson
                engineImports.add('SpotLight')
                useVec3()
                nodeBody(`scene.spotLights.push(`)
                nodeBody(`    new SpotLight({`)
                nodeBody(`        parent: ${varName},`)
                nodeBody(`        color: ${vec3Literal(json.color)},`)
                nodeBody(`        intensity: ${num(json.intensity)},`)
                nodeBody(`        position: ${vec3Literal(json.position)},`)
                nodeBody(`        direction: ${vec3Literal(json.direction)},`)
                nodeBody(`        cutoff: ${num(json.cutoff)},`)
                nodeBody(
                    `        attenuationConstant: ${num(json.attenuationConstant)},`
                )
                nodeBody(
                    `        attenuationLinear: ${num(json.attenuationLinear)},`
                )
                nodeBody(
                    `        attenuationExponential: ${num(json.attenuationExponential)},`
                )
                nodeBody(`    })`)
                nodeBody(`)`)
                break
            }
            case 'camera': {
                const json = component as ICameraComponentJson
                nodeBody(`${varName}.fov = ${num(json.fov)}`)
                if (json.active) {
                    activeCameraVar = varName
                }
                break
            }
            case 'rigidBody': {
                const json = component as IRigidBodyComponentJson
                engineImports.add('RigidBody')
                nodeBody(
                    `new RigidBody(${varName}, scene.physics, { type: '${json.bodyType}' })`
                )
                break
            }
            case 'collider': {
                const json = component as IColliderComponentJson
                engineImports.add('Collider')
                useVec3()
                nodeBody(`new Collider(${varName}, scene.physics, {`)
                nodeBody(`    shape: ${shapeLiteral(json.shape)},`)
                nodeBody(`    offset: ${vec3Literal(json.offset)},`)
                nodeBody(
                    `    layers: { membership: ${json.layers.membership}, filter: ${json.layers.filter} },`
                )
                if (json.density !== undefined) {
                    nodeBody(`    density: ${num(json.density)},`)
                }
                nodeBody(`})`)
                break
            }
            case 'decal': {
                const json = component as IDecalComponentJson
                engineImports.add('Decal')
                useVec3()
                // decals that share an identical material reuse one upload,
                // exactly like the editor's material cache
                const materialKey = JSON.stringify(json.material)
                let materialVar = decalMaterialVars.get(materialKey)
                if (!materialVar) {
                    materialVar = name(
                        `decal material ${decalMaterialVars.size + 1}`
                    )
                    decalMaterialVars.set(materialKey, materialVar)
                    nodeBody(
                        `const ${materialVar} = await scene.decals.createMaterial({`
                    )
                    for (const channel of [
                        'baseColor',
                        'normal',
                        'metallicRoughness',
                        'emission',
                    ] as const) {
                        const assetId = json.material[channel]
                        if (!assetId) {
                            continue
                        }
                        const asset = document.assets?.[assetId]
                        if (!asset || asset.kind !== 'image') {
                            nodeBody(
                                `    // ${channel} references unknown image asset '${assetId}' — skipped`
                            )
                            continue
                        }
                        nodeBody(
                            `    ${channel}: await createImageBitmap(await (await fetch('./static/${asset.path}')).blob()),`
                        )
                    }
                    const factor = json.material.baseColorFactor
                    if (factor) {
                        nodeBody(
                            `    baseColorFactor: new Float32Array([${factor.map(num).join(', ')}]),`
                        )
                    }
                    if (json.material.emissiveFactor) {
                        nodeBody(
                            `    emissiveFactor: ${vec3Literal(json.material.emissiveFactor)},`
                        )
                    }
                    if (json.material.metallic !== undefined) {
                        nodeBody(
                            `    metallic: ${num(json.material.metallic)},`
                        )
                    }
                    if (json.material.roughness !== undefined) {
                        nodeBody(
                            `    roughness: ${num(json.material.roughness)},`
                        )
                    }
                    if (json.material.occlusion !== undefined) {
                        nodeBody(
                            `    occlusion: ${num(json.material.occlusion)},`
                        )
                    }
                    if (json.material.normalScale !== undefined) {
                        nodeBody(
                            `    normalScale: ${num(json.material.normalScale)},`
                        )
                    }
                    if (json.material.affectsOrm) {
                        nodeBody(`    affectsOrm: true,`)
                    }
                    nodeBody(`})`)
                }
                nodeBody(`new Decal(${varName}, scene.decals, {`)
                nodeBody(`    material: ${materialVar},`)
                nodeBody(`    position: ${vec3Literal(json.position)},`)
                nodeBody(`    normal: ${vec3Literal(json.normal)},`)
                // the document authors degrees, the engine takes radians
                nodeBody(`    roll: ${num((json.roll * Math.PI) / 180)},`)
                nodeBody(`    size: ${vec3Literal(json.size)},`)
                if (json.opacity !== undefined) {
                    nodeBody(`    opacity: ${num(json.opacity)},`)
                }
                if (json.lifetime !== undefined) {
                    nodeBody(`    lifetime: ${num(json.lifetime)},`)
                }
                if (json.fadeTime !== undefined) {
                    nodeBody(`    fadeTime: ${num(json.fadeTime)},`)
                }
                if (json.priority !== undefined) {
                    nodeBody(`    priority: ${num(json.priority)},`)
                }
                if (json.angleFade !== undefined) {
                    nodeBody(`    angleFade: ${num(json.angleFade)},`)
                }
                nodeBody(`})`)
                break
            }
            case 'animator': {
                const json = component as IAnimatorComponentJson
                if (!json.defaultClip) {
                    break
                }
                const rootVar = modelRootVars.get(nodeId)
                const animatorVar = `${varName}Animator`
                nodeBody(
                    `const ${animatorVar} = ${rootVar ? `${rootVar}.animator ?? ` : ''}${varName}.animator`
                )
                const options: string[] = []
                if (json.loop !== undefined) {
                    options.push(`loop: ${json.loop}`)
                }
                if (json.speed !== undefined) {
                    options.push(`speed: ${num(json.speed)}`)
                }
                if (json.fade !== undefined) {
                    options.push(`fade: ${num(json.fade)}`)
                }
                nodeBody(
                    `${animatorVar}?.play(${str(json.defaultClip)}${options.length > 0 ? `, { ${options.join(', ')} }` : ''})`
                )
                break
            }
            case 'audioListener': {
                const json = component as IAudioListenerComponentJson
                engineImports.add('AudioListener')
                nodeBody(
                    `new AudioListener(${varName}, scene.audio, { enabled: ${json.enabled ?? true} })`
                )
                break
            }
            case 'audioSource': {
                const json = component as IAudioSourceComponentJson
                const asset = json.asset
                    ? document.assets?.[json.asset]
                    : undefined
                if (json.asset && (!asset || asset.kind !== 'audio')) {
                    nodeBody(
                        `// audio source references unknown asset '${json.asset}' — skipped`
                    )
                    break
                }
                engineImports.add('AudioSource')
                let clipExpression = 'null'
                const audioAsset = asset?.kind === 'audio' ? asset : undefined
                if (audioAsset) {
                    const clipVar = name(`${varName} ${json.asset} clip`)
                    nodeBody(
                        `const ${clipVar} = await scene.audio.loadClip('./static/${audioAsset.path}')`
                    )
                    clipExpression = clipVar
                }
                nodeBody(`new AudioSource(${varName}, scene.audio, {`)
                nodeBody(`    clip: ${clipExpression},`)
                nodeBody(`    enabled: ${json.enabled ?? true},`)
                nodeBody(`    playOnAwake: ${json.playOnAwake ?? false},`)
                nodeBody(`    spatial: ${json.spatial ?? true},`)
                nodeBody(`    loop: ${json.loop ?? false},`)
                nodeBody(`    volume: ${num(json.volume ?? 1)},`)
                nodeBody(`    muted: ${json.muted ?? false},`)
                nodeBody(`    playbackRate: ${num(json.playbackRate ?? 1)},`)
                nodeBody(`    panningModel: '${json.panningModel ?? 'HRTF'}',`)
                nodeBody(
                    `    distanceModel: '${json.distanceModel ?? 'inverse'}',`
                )
                nodeBody(`    refDistance: ${num(json.refDistance ?? 1)},`)
                nodeBody(`    maxDistance: ${num(json.maxDistance ?? 10000)},`)
                nodeBody(`    rolloffFactor: ${num(json.rolloffFactor ?? 1)},`)
                nodeBody(
                    `    coneInnerAngle: ${num(json.coneInnerAngle ?? 360)},`
                )
                nodeBody(
                    `    coneOuterAngle: ${num(json.coneOuterAngle ?? 360)},`
                )
                nodeBody(`    coneOuterGain: ${num(json.coneOuterGain ?? 0)},`)
                nodeBody(`})`)
                break
            }
            case 'script': {
                const json = component as IScriptComponentJson
                const asset = document.assets?.[json.asset]
                if (!asset || asset.kind !== 'script') {
                    nodeBody(
                        `// script component references unknown asset '${json.asset}' — skipped`
                    )
                    break
                }
                needsScripts = true
                let script = scriptImports.get(json.asset)
                if (!script) {
                    script = {
                        alias: name(json.asset),
                        path: asset.path,
                    }
                    scriptImports.set(json.asset, script)
                }
                engineImports.add('ScriptComponent')
                engineImports.add('type IScriptDefinition')
                nodeBody(
                    `new ScriptComponent(${varName}, scene.scripts, ${script.alias} as unknown as IScriptDefinition, {`
                )
                nodeBody(`    asset: ${str(json.asset)},`)
                if (json.cid) {
                    nodeBody(`    persistenceId: ${str(json.cid)},`)
                }
                nodeBody(`    enabled: ${json.enabled ?? true},`)
                nodeBody(
                    `    properties: ${JSON.stringify(json.properties ?? {})},`
                )
                nodeBody(
                    `    resolveNode: (nodeId) => documentNodes.get(nodeId),`
                )
                nodeBody(`})`)
                break
            }
            case 'characterController': {
                const json = component as ICharacterControllerComponentJson
                needsCharacterController = true
                const controllerVar = `${varName}Controller`
                nodeBody(
                    `const ${controllerVar} = new CharacterController(${varName}, scene.physics, {`
                )
                if (json.offset !== undefined) {
                    nodeBody(`    offset: ${num(json.offset)},`)
                }
                if (json.autostep) {
                    nodeBody(
                        `    autostep: { maxHeight: ${num(json.autostep.maxHeight)}, minWidth: ${num(json.autostep.minWidth)} },`
                    )
                }
                if (json.maxSlopeClimbAngle !== undefined) {
                    nodeBody(
                        `    maxSlopeClimbAngle: ${num(json.maxSlopeClimbAngle)},`
                    )
                }
                if (json.minSlopeSlideAngle !== undefined) {
                    nodeBody(
                        `    minSlopeSlideAngle: ${num(json.minSlopeSlideAngle)},`
                    )
                }
                if (json.snapToGround !== undefined) {
                    nodeBody(`    snapToGround: ${num(json.snapToGround)},`)
                }
                if (json.applyImpulsesToDynamicBodies !== undefined) {
                    nodeBody(
                        `    applyImpulsesToDynamicBodies: ${json.applyImpulsesToDynamicBodies},`
                    )
                }
                nodeBody(`})`)
                // default FPS input driver so the exported game is playable
                // out of the box (WASD + LMB-drag look, Space jumps)
                nodeBody(
                    `const ${varName}Fps = new FPSController({ canvas, gameObject: ${varName}, character: ${controllerVar} })`
                )
                fpsControllerVars.push(`${varName}Fps`)
                nodeBody(`frameUpdates.push((dt) => ${varName}Fps.update(dt))`)
                break
            }
        }
    }

    return {
        main: assemble(),
        needsPrimitives,
        needsCharacterController,
        needsScripts,
    }

    function assemble(): string {
        const out: string[] = []
        out.push(
            `/**`,
            ` * ${document.meta?.name ?? 'wheezy scene'} — generated scene builder.`,
            ` *`,
            ` * Hand-written-style engine code reconstructed from the editor's scene`,
            ` * document: plain @wheezy/engine API calls, no editor runtime and no`,
            ` * document JSON at runtime. Assets live under ./static/.`,
            ` */`,
            `import {`
        )
        for (const imported of [...engineImports].sort()) {
            out.push(`    ${imported},`)
        }
        out.push(`} from '@wheezy/engine'`)
        for (const { alias, path } of scriptImports.values()) {
            out.push(`import ${alias} from ${str(`./${path}`)}`)
        }
        if (needsWgpuMatrix) {
            const parts: string[] = []
            if (needsMat4) {
                parts.push('mat4')
            }
            if (needsVec3) {
                parts.push('vec3')
            }
            if (parts.length > 0) {
                out.push(`import { ${parts.join(', ')} } from 'wgpu-matrix'`)
            }
        }
        if (needsPrimitives) {
            out.push(`import { createPrimitiveMesh } from './primitives'`)
        }
        if (needsCharacterController) {
            out.push(
                `import { CharacterController } from './CharacterController'`,
                `import { FPSController } from './FPSController'`
            )
        }
        out.push(
            ``,
            `export async function buildScene(canvas: HTMLCanvasElement): Promise<Scene> {`,
            `    // per-frame gameplay drivers (character input) — the base Scene`,
            `    // requires an onRender override, so the app scene is a subclass`,
            `    const frameUpdates: Array<(dt: number) => void> = []`,
            `    const documentNodes = new Map<string, IGameObject>()`,
            ``,
            `    class GameScene extends Scene {`,
            `        override onRender(dt: number) {`,
            `            for (const update of frameUpdates) {`,
            `                update(dt)`,
            `            }`,
            `        }`,
            `    }`,
            ``,
            `    const scene = new GameScene()`,
            `    await scene.init()`,
            ``
        )
        if (environmentLines.length > 0) {
            out.push(`    // ---------- environment ----------`)
            out.push(...environmentLines)
            out.push(``)
        }
        out.push(...nodeLines)
        out.push(``)
        if (activeCameraVar) {
            out.push(`    scene.camera = ${activeCameraVar}`)
            for (const controller of fpsControllerVars) {
                out.push(
                    `    ${controller}.camera = scene.camera as PerspectiveCamera`
                )
            }
        }
        out.push(`    return scene`, `}`)
        return out.join('\n') + '\n'
    }
}
