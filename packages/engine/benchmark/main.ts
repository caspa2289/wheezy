import {
    Collider,
    DirectionalLightV2,
    GameObject,
    type GLTFAccessor,
    type IGameObject,
    type IMaterial,
    type IMesh,
    type IScene,
    type ISkin,
    Mesh,
    PerspectiveCamera,
    PointLight,
    Profiler,
    RigidBody,
    Scene,
    ScriptComponent,
    SpotLight,
    Transform,
    createSolidSkybox,
    engine,
    initEngine,
    isEngineReady,
    renderer,
} from '../index'
import { mat4, vec3, vec4 } from 'wgpu-matrix'
import {
    FINAL_RENDER_RESOURCE,
    RenderPipeline,
    type RenderStage,
} from '../src/engine/core/Renderer/RenderPipeline'
import {
    createAlbedoPipeline,
    createDeferredPipeline,
} from '../src/engine/core/Renderer/PipelinePresets'
import { FullscreenEffectStage } from '../src/engine/core/Renderer/FullscreenEffectStage'

type MetricStats = { mean: number; median: number; p95: number; count: number }
type ScenarioResult = {
    scenario: string
    frames: number
    frame: MetricStats
    metrics: Record<string, MetricStats>
    drawCallsPerFrame: number
    trianglesPerFrame: number
    computeDispatchesPerFrame: number
    uploadBytesPerFrame: number
    resources: Record<string, number>
    heapBeforeGC?: number
    heapAfterGC?: number
    extra?: Record<string, number>
}

const resources = {
    draws: 0,
    triangles: 0,
    dispatches: 0,
    uploadBytes: 0,
    texturesCreated: 0,
    texturesDestroyed: 0,
    textureBytesCreated: 0,
    textureBytesDestroyed: 0,
    buffersCreated: 0,
    buffersDestroyed: 0,
    bufferBytesCreated: 0,
    bufferBytesDestroyed: 0,
}
const textureBytes = new Map<GPUTexture, number>()
const bufferBytes = new Map<GPUBuffer, number>()
const bytesPerPixel: Record<string, number> = {
    rgba8unorm: 4,
    'rgba8unorm-srgb': 4,
    bgra8unorm: 4,
    'bgra8unorm-srgb': 4,
    rgba16float: 8,
    depth32float: 4,
}

const dimensions = (size: GPUExtent3D): [number, number, number] => {
    if (Array.isArray(size)) {
        return [size[0] ?? 1, size[1] ?? 1, size[2] ?? 1]
    }
    const value = size as GPUExtent3DDict
    return [value.width, value.height ?? 1, value.depthOrArrayLayers ?? 1]
}

const instrument = () => {
    const draw = GPURenderPassEncoder.prototype.drawIndexed
    GPURenderPassEncoder.prototype.drawIndexed = function (
        indexCount,
        ...args
    ) {
        resources.draws++
        resources.triangles +=
            (indexCount / 3) * ((args[0] as number | undefined) ?? 1)
        return draw.call(this, indexCount, ...args)
    }
    const dispatch = GPUComputePassEncoder.prototype.dispatchWorkgroups
    GPUComputePassEncoder.prototype.dispatchWorkgroups = function (...args) {
        resources.dispatches++
        return dispatch.apply(this, args)
    }
    const write = GPUQueue.prototype.writeBuffer
    GPUQueue.prototype.writeBuffer = function (
        buffer,
        offset,
        data,
        dataOffset?,
        size?
    ) {
        resources.uploadBytes += size ?? data.byteLength
        return write.call(this, buffer, offset, data as any, dataOffset, size)
    }
    const createTexture = GPUDevice.prototype.createTexture
    GPUDevice.prototype.createTexture = function (descriptor) {
        const texture = createTexture.call(this, descriptor)
        const [width, height, layers] = dimensions(descriptor.size)
        let bytes = 0
        const bpp = bytesPerPixel[descriptor.format] ?? 0
        for (let mip = 0; mip < (descriptor.mipLevelCount ?? 1); mip++) {
            bytes +=
                Math.max(1, width >> mip) *
                Math.max(1, height >> mip) *
                layers *
                bpp
        }
        resources.texturesCreated++
        resources.textureBytesCreated += bytes
        textureBytes.set(texture, bytes)
        return texture
    }
    const destroyTexture = GPUTexture.prototype.destroy
    GPUTexture.prototype.destroy = function () {
        resources.texturesDestroyed++
        resources.textureBytesDestroyed += textureBytes.get(this) ?? 0
        textureBytes.delete(this)
        return destroyTexture.call(this)
    }
    const createBuffer = GPUDevice.prototype.createBuffer
    GPUDevice.prototype.createBuffer = function (descriptor) {
        const buffer = createBuffer.call(this, descriptor)
        resources.buffersCreated++
        resources.bufferBytesCreated += descriptor.size
        bufferBytes.set(buffer, descriptor.size)
        return buffer
    }
    const destroyBuffer = GPUBuffer.prototype.destroy
    GPUBuffer.prototype.destroy = function () {
        resources.buffersDestroyed++
        resources.bufferBytesDestroyed += bufferBytes.get(this) ?? 0
        bufferBytes.delete(this)
        return destroyBuffer.call(this)
    }
}

const summarize = (values: number[]): MetricStats => {
    const sorted = [...values].sort((a, b) => a - b)
    return {
        mean:
            values.reduce((sum, value) => sum + value, 0) /
            Math.max(1, values.length),
        median: sorted[Math.floor(sorted.length * 0.5)] ?? 0,
        p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        count: values.length,
    }
}

class BenchmarkScene extends Scene {
    frame?: (dt: number) => void
    override onRender(dt: number) {
        this.frame?.(dt)
    }
}

const nextFrame = () => new Promise<number>(requestAnimationFrame)
const heap = () =>
    (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
        ?.usedJSHeapSize ?? 0

let recording = false
const metricValues = new Map<string, number[]>()
const profilerSample = Profiler.sample.bind(Profiler)
Profiler.sample = (metric, value) => {
    if (recording) {
        const values = metricValues.get(metric) ?? []
        values.push(value)
        metricValues.set(metric, values)
    }
    profilerSample(metric, value)
}

const accessor = (
    scene: IScene,
    id: string,
    data: Float32Array | Uint16Array,
    elementType: GPUVertexFormat,
    usage: GPUBufferUsageFlags
): GLTFAccessor => {
    scene.bufferStorage.buffers.set(id, data.buffer as ArrayBuffer)
    return {
        bufferId: id,
        byteOffset: 0,
        byteLength: data.byteLength,
        byteStride:
            data instanceof Float32Array
                ? elementType === 'float32x2'
                    ? 8
                    : 12
                : 2,
        count:
            data instanceof Float32Array
                ? data.length / (elementType === 'float32x2' ? 2 : 3)
                : data.length,
        componentType: data instanceof Float32Array ? 5126 : 5123,
        elementType,
        usage,
        ...(data instanceof Float32Array && id.includes('position')
            ? { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }
            : {}),
    }
}

const solid = (
    device: GPUDevice,
    rgba: number[],
    format: GPUTextureFormat = 'rgba8unorm'
) => {
    const texture = device.createTexture({
        size: [1, 1],
        format,
        usage:
            GPUTextureUsage.TEXTURE_BINDING |
            GPUTextureUsage.COPY_DST |
            GPUTextureUsage.RENDER_ATTACHMENT,
    })
    device.queue.writeTexture(
        { texture },
        new Uint8Array(rgba),
        { bytesPerRow: 4 },
        [1, 1]
    )
    return texture
}

const createMaterial = (scene: IScene): IMaterial => {
    const device = renderer.device
    const base = solid(device, [210, 180, 150, 255], 'rgba8unorm-srgb')
    const white = solid(device, [255, 255, 255, 255])
    const normal = solid(device, [128, 128, 255, 255])
    const black = solid(device, [0, 0, 0, 255])
    const sampler = device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
    })
    const entry = (texture: GPUTexture) => ({
        view: texture.createView(),
        sampler,
        texture,
    })
    const material = {
        name: 'benchmark shared',
        sourceId: 'benchmark-shared',
        baseColorFactor: vec4.create(1, 1, 1, 1),
        metallicFactor: 0.2,
        roughnessFactor: 0.65,
        emissiveFactor: vec3.create(0, 0, 0),
        baseColorTexture: entry(base),
        metallicRoughnessTexture: entry(white),
        normalTexture: entry(normal),
        occlusionTexture: entry(white),
        emissiveTexture: entry(black),
    }
    scene.materialStorage.materials.set('benchmark', material)
    return material
}

interface CubeGeometry {
    positions: GLTFAccessor
    indices: GLTFAccessor
    normals: GLTFAccessor
    uvs: GLTFAccessor
    tangents: GLTFAccessor
}

const createCubeGeometry = (scene: IScene): CubeGeometry => {
    const positions = new Float32Array([
        -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
        -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    ])
    const normals = new Float32Array(positions)
    const tangents = new Float32Array(positions.length)
    const uvs = new Float32Array((positions.length / 3) * 2)
    for (let i = 0; i < tangents.length; i += 3) tangents[i] = 1
    const indices = new Uint16Array([
        0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
        2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
    ])
    return {
        positions: accessor(
            scene,
            'cube-position',
            positions,
            'float32x3',
            GPUBufferUsage.VERTEX
        ),
        indices: accessor(
            scene,
            'cube-indices',
            indices,
            'uint16',
            GPUBufferUsage.INDEX
        ),
        normals: accessor(
            scene,
            'cube-normal',
            normals,
            'float32x3',
            GPUBufferUsage.VERTEX
        ),
        uvs: accessor(
            scene,
            'cube-uv',
            uvs,
            'float32x2',
            GPUBufferUsage.VERTEX
        ),
        tangents: accessor(
            scene,
            'cube-tangent',
            tangents,
            'float32x3',
            GPUBufferUsage.VERTEX
        ),
    }
}

const addMeshNode = (
    scene: IScene,
    geometry: CubeGeometry,
    material: IMaterial,
    x: number,
    y: number,
    z: number,
    extras?: ConstructorParameters<typeof Mesh>[7]
) => {
    const node = new GameObject()
    new Transform(node, mat4.translation(vec3.create(x, y, z)))
    const mesh = new Mesh(
        node,
        geometry.positions,
        geometry.indices,
        geometry.normals,
        geometry.uvs,
        geometry.tangents,
        material,
        extras
    )
    mesh.castShadow = false
    scene.objectManager.addObject(node, scene.root)
    return { node, mesh }
}

const createScene = async (): Promise<BenchmarkScene> => {
    const scene = new BenchmarkScene({
        camera: new PerspectiveCamera({
            canvasWidth: renderer.context.canvas.width,
            canvasHeight: renderer.context.canvas.height,
            position: vec3.create(0, 13, 30),
            target: vec3.create(0, 0, 0),
            zNear: 0.1,
            zFar: 250,
        }),
    })
    await scene.init()
    return scene
}

const grid = (
    scene: IScene,
    count: number,
    castShadow = false,
    extras?: ConstructorParameters<typeof Mesh>[7]
) => {
    const geometry = createCubeGeometry(scene)
    const material = createMaterial(scene)
    const meshes: IMesh[] = []
    const columns = Math.ceil(Math.sqrt(count))
    for (let i = 0; i < count; i++) {
        const x = ((i % columns) - columns / 2) * 1.2
        const z = (Math.floor(i / columns) - columns / 2) * 1.2
        const result = addMeshNode(scene, geometry, material, x, 0, z, extras)
        result.mesh.castShadow = castShadow
        meshes.push(result.mesh)
    }
    return meshes
}

const addPointLights = (scene: IScene, count: number, shadows: boolean) => {
    const columns = Math.ceil(Math.sqrt(count))
    for (let i = 0; i < count; i++) {
        const node = new GameObject()
        new Transform(
            node,
            mat4.translation(
                vec3.create(
                    ((i % columns) - columns / 2) * 2,
                    4,
                    (Math.floor(i / columns) - columns / 2) * 2
                )
            )
        )
        scene.objectManager.addObject(node, scene.root)
        const light = new PointLight({
            parent: node,
            color: vec3.create(0.5 + (i % 3) * 0.25, 0.65, 1 - (i % 3) * 0.2),
            intensity: 2,
            attenuationConstant: 1,
            attenuationLinear: 0.15,
            attenuationExponential: 0.08,
        })
        ;(light as unknown as { castShadow: boolean }).castShadow = shadows
        scene.pointLights.push(light)
    }
}

const addShadowLights = (scene: IScene) => {
    const sunNode = new GameObject()
    new Transform(sunNode)
    scene.objectManager.addObject(sunNode, scene.root)
    scene.directionalLights.push(
        new DirectionalLightV2({
            parent: sunNode,
            direction: vec3.create(-0.4, -1, -0.2),
            intensity: 2,
        })
    )
    for (let i = 0; i < 2; i++) {
        const node = new GameObject()
        new Transform(
            node,
            mat4.translation(vec3.create(i === 0 ? -8 : 8, 8, 4))
        )
        scene.objectManager.addObject(node, scene.root)
        scene.spotLights.push(
            new SpotLight({
                parent: node,
                direction: vec3.create(0, -1, 0),
                cutoff: 35,
                intensity: 8,
            })
        )
    }
}

class NoopBehavior {
    gameObject!: IGameObject
    scene!: IScene
    static properties = {}
    onUpdate() {}
}

const buildScenario = async (
    name: string,
    scene: BenchmarkScene
): Promise<Record<string, number>> => {
    if (name === 'geometry') {
        grid(scene, 2000)
    } else if (name === 'pipeline-albedo') {
        renderer.setPipeline(createAlbedoPipeline())
        grid(scene, 600, true)
        addPointLights(scene, 32, false)
        addShadowLights(scene)
    } else if (name === 'pipeline-effect') {
        renderer.setPipeline(createDeferredPipeline())
        renderer.pipeline.add(
            new FullscreenEffectStage({
                id: 'player-damage-flash',
                input: 'scene.hdr',
                output: 'scene.hdr',
                shader: `
                    fn effect_main(uv: vec2f, color: vec4f) -> vec4f {
                        let flash = 0.25 + 0.25 * sin(uv.x * 3.14159265);
                        return vec4f(color.rgb + vec3f(flash, 0.0, flash), color.a);
                    }
                `,
            }),
            { before: 'tonemap' }
        )
        grid(scene, 600, true)
        addPointLights(scene, 32, false)
        addShadowLights(scene)
    } else if (name === 'pipeline-effect-toggle') {
        renderer.setPipeline(createDeferredPipeline())
        const effect = new FullscreenEffectStage({
            id: 'player-damage-flash',
            input: 'scene.hdr',
            output: 'scene.hdr',
            shader: `
                fn effect_main(uv: vec2f, color: vec4f) -> vec4f {
                    return vec4f(color.rgb * 0.75 + vec3f(0.1, 0.0, 0.1), color.a);
                }
            `,
        })
        let tick = 0
        scene.frame = () => {
            tick++
            if (tick % 15 !== 0) return
            if (renderer.pipeline.has(effect.id)) {
                renderer.pipeline.remove(effect.id)
            } else {
                renderer.pipeline.add(effect, { before: 'tonemap' })
            }
        }
        grid(scene, 200, true)
        addShadowLights(scene)
    } else if (name === 'pipeline-effects-4') {
        renderer.setPipeline(createDeferredPipeline())
        for (let i = 0; i < 4; i++) {
            renderer.pipeline.add(
                new FullscreenEffectStage({
                    id: `effect-${i}`,
                    input: 'scene.hdr',
                    output: 'scene.hdr',
                    shader: `
                        fn effect_main(uv: vec2f, color: vec4f) -> vec4f {
                            return vec4f(color.rgb * 0.98, color.a);
                        }
                    `,
                }),
                { before: 'tonemap' }
            )
        }
        grid(scene, 200, true)
        addShadowLights(scene)
    } else if (name === 'pipeline-resize') {
        renderer.setPipeline(createDeferredPipeline())
        renderer.pipeline.add(
            new FullscreenEffectStage({
                id: 'resize-effect',
                input: 'scene.hdr',
                output: 'scene.hdr',
                shader: `
                    fn effect_main(uv: vec2f, color: vec4f) -> vec4f {
                        return color;
                    }
                `,
            }),
            { before: 'tonemap' }
        )
        let tick = 0
        scene.frame = () => {
            tick++
            if (tick === 30) renderer.resize(640, 360)
            if (tick === 60) renderer.resize(1280, 720)
        }
        grid(scene, 200, true)
        addShadowLights(scene)
    } else if (name === 'pipeline-default') {
        grid(scene, 600, true)
        addPointLights(scene, 32, false)
        addShadowLights(scene)
    } else if (name === 'lights') {
        grid(scene, 600)
        addPointLights(scene, 96, false)
    } else if (name === 'shadows') {
        grid(scene, 800, true)
        addShadowLights(scene)
    } else if (name === 'skinning') {
        const joints: IGameObject[] = []
        const inverseBindMatrices = new Float32Array(8 * 16)
        for (let i = 0; i < 8; i++) {
            const joint = new GameObject()
            new Transform(joint)
            scene.objectManager.addObject(joint, scene.root)
            joints.push(joint)
            inverseBindMatrices.set(mat4.identity(), i * 16)
        }
        const skin: ISkin = {
            name: 'benchmark skin',
            joints,
            jointIds: joints.map((joint) => joint.id),
            inverseBindMatrices,
            jointCount: 8,
            paletteOffset: -1,
        }
        scene.skins.push(skin)
        const jointValues = new Uint16Array(8 * 4)
        const weightValues = new Float32Array(8 * 4)
        for (let i = 0; i < 8; i++) weightValues[i * 4] = 1
        const jointsAccessor = accessor(
            scene,
            'skin-joints',
            new Float32Array(jointValues),
            'uint16x4',
            GPUBufferUsage.VERTEX
        )
        jointsAccessor.byteStride = 8
        jointsAccessor.byteLength = jointValues.byteLength
        jointsAccessor.count = 8
        jointsAccessor.componentType = 5123
        scene.bufferStorage.buffers.set(
            'skin-joints',
            jointValues.buffer as ArrayBuffer
        )
        const weights = accessor(
            scene,
            'skin-weights',
            weightValues,
            'float32x4',
            GPUBufferUsage.VERTEX
        )
        weights.byteStride = 16
        weights.count = 8
        grid(scene, 128, false, { skin, joints: jointsAccessor, weights })
    } else if (name === 'morph') {
        const geometry = createCubeGeometry(scene)
        const material = createMaterial(scene)
        const positions = new Float32Array(geometry.positions.byteLength)
        const positionAccessor = accessor(
            scene,
            'morph-position',
            positions,
            'float32x3',
            GPUBufferUsage.VERTEX
        )
        const meshes: IMesh[] = []
        for (let i = 0; i < 128; i++) {
            const result = addMeshNode(
                scene,
                geometry,
                material,
                (i % 16) * 1.2 - 9,
                0,
                Math.floor(i / 16) * 1.2 - 5,
                {
                    morphTargets: {
                        positions: [positionAccessor, positionAccessor],
                        normals: [undefined, undefined],
                        targetCount: 2,
                        vertexCount: 8,
                    },
                    morphWeights: new Float32Array(8),
                }
            )
            meshes.push(result.mesh)
        }
        let time = 0
        scene.frame = (dt) => {
            time += dt
            for (const mesh of meshes)
                mesh.morphWeights![0] = Math.sin(time) * 0.5 + 0.5
        }
    } else if (name === 'scripts') {
        const geometry = createCubeGeometry(scene)
        const material = createMaterial(scene)
        for (let i = 0; i < 1000; i++) {
            const result = addMeshNode(
                scene,
                geometry,
                material,
                (i % 32) * 1.2 - 18,
                0,
                Math.floor(i / 32) * 1.2 - 18
            )
            new ScriptComponent(result.node, scene.scripts, NoopBehavior)
        }
    } else if (name === 'physics') {
        const meshes = grid(scene, 200)
        for (let i = 0; i < meshes.length; i++) {
            const mesh = meshes[i]!
            mesh.parent.transform.position[1] = 4 + Math.floor(i / 20) * 0.4
            new RigidBody(mesh.parent, scene.physics, { type: 'dynamic' })
            new Collider(mesh.parent, scene.physics, {
                shape: { type: 'sphere', radius: 0.5 },
            })
        }
    } else if (name === 'graph') {
        let parent = scene.root
        let deepest = parent
        for (let i = 0; i < 512; i++) {
            const node = new GameObject()
            new Transform(node, mat4.translation(vec3.create(0.01, 0, 0)))
            scene.objectManager.addObject(node, parent)
            parent = node
            deepest = node
        }
        for (let i = 0; i < 512; i++) {
            const node = new GameObject()
            new Transform(node)
            scene.objectManager.addObject(node, scene.root)
        }
        const output = mat4.create()
        const start = performance.now()
        for (let i = 0; i < 1000; i++)
            scene.objectManager.resolveWorldMatrix(deepest, output)
        return { resolveDeep1000Ms: performance.now() - start }
    } else if (name === 'pipeline-variants') {
        const coldStart = performance.now()
        renderer.setGeometryVariant('unlit')
        const coldMs = performance.now() - coldStart
        const warmStart = performance.now()
        for (let i = 0; i < 1000; i++) {
            renderer.setGeometryVariant(i % 2 === 0 ? 'deferred' : 'unlit')
        }
        renderer.setGeometryVariant('deferred')
        return {
            geometryVariantColdMs: coldMs,
            geometryVariantWarmMeanMs: (performance.now() - warmStart) / 1000,
        }
    } else if (name === 'pipeline-planning') {
        const stages: RenderStage[] = [
            { id: 'geometry', writes: ['scene.color'] },
            {
                id: 'overlay',
                reads: ['scene.color'],
                writes: ['scene.color'],
                shouldRun: (frame: { overlay: boolean }) => frame.overlay,
            },
            {
                id: 'present',
                reads: ['scene.color'],
                writes: [FINAL_RENDER_RESOURCE],
            },
        ]
        const pipeline = new RenderPipeline(stages)
        const compileStart = performance.now()
        for (let i = 0; i < 200; i++) {
            pipeline.replace(stages)
            pipeline.compile()
        }
        const compileMeanMs = (performance.now() - compileStart) / 200
        const resolveStart = performance.now()
        for (let i = 0; i < 10_000; i++) {
            pipeline.resolve({ overlay: (i & 1) === 0 })
        }
        return {
            pipelineCompileMeanMs: compileMeanMs,
            pipelineResolveMeanMs: (performance.now() - resolveStart) / 10_000,
        }
    } else if (name === 'environment') {
        grid(scene, 1)
        const timings: number[] = []
        for (let i = 0; i < 4; i++) {
            const start = performance.now()
            renderer.setSkyBoxTexture(
                await createSolidSkybox(vec3.create(0.1, 0.2, 0.3))
            )
            await renderer.device.queue.onSubmittedWorkDone()
            timings.push(performance.now() - start)
        }
        return {
            environmentFirstMs: timings[0]!,
            environmentSecondMs: timings[1]!,
            environmentMeanMs:
                timings.reduce((sum, value) => sum + value, 0) / timings.length,
        }
    } else {
        throw new Error(`Unknown scenario ${name}`)
    }
    return {}
}

let activeScene: BenchmarkScene | undefined
const api = {
    async run(
        scenario: string,
        frames = 120,
        warmup = 30
    ): Promise<ScenarioResult> {
        if (activeScene) throw new Error('Previous scenario is still active')
        const scene = await createScene()
        activeScene = scene
        const extra = await buildScenario(scenario, scene)
        engine.scene = scene
        engine.render()
        for (let i = 0; i < warmup; i++) await nextFrame()

        const frameTimes: number[] = []
        let previous = await nextFrame()
        const resourcesStart = {
            draws: resources.draws,
            triangles: resources.triangles,
            dispatches: resources.dispatches,
            uploadBytes: resources.uploadBytes,
            texturesCreated: resources.texturesCreated,
            texturesDestroyed: resources.texturesDestroyed,
            textureBytesCreated: resources.textureBytesCreated,
            textureBytesDestroyed: resources.textureBytesDestroyed,
            buffersCreated: resources.buffersCreated,
            buffersDestroyed: resources.buffersDestroyed,
            bufferBytesCreated: resources.bufferBytesCreated,
            bufferBytesDestroyed: resources.bufferBytesDestroyed,
        }
        metricValues.clear()
        recording = true
        for (let i = 0; i < frames; i++) {
            const now = await nextFrame()
            frameTimes.push(now - previous)
            previous = now
        }
        recording = false
        const resourcesEnd = { ...resources }
        await new Promise((resolve) => setTimeout(resolve, 100))
        const metrics: Record<string, MetricStats> = {}
        for (const [name, values] of metricValues)
            metrics[name] = summarize(values)
        return {
            scenario,
            frames,
            frame: summarize(frameTimes),
            metrics,
            drawCallsPerFrame:
                (resourcesEnd.draws - resourcesStart.draws) / frames,
            trianglesPerFrame:
                (resourcesEnd.triangles - resourcesStart.triangles) / frames,
            computeDispatchesPerFrame:
                (resourcesEnd.dispatches - resourcesStart.dispatches) / frames,
            uploadBytesPerFrame:
                (resourcesEnd.uploadBytes - resourcesStart.uploadBytes) /
                frames,
            resources: {
                texturesCreated:
                    resourcesEnd.texturesCreated -
                    resourcesStart.texturesCreated,
                texturesDestroyed:
                    resourcesEnd.texturesDestroyed -
                    resourcesStart.texturesDestroyed,
                textureBytesCreated:
                    resourcesEnd.textureBytesCreated -
                    resourcesStart.textureBytesCreated,
                textureBytesDestroyed:
                    resourcesEnd.textureBytesDestroyed -
                    resourcesStart.textureBytesDestroyed,
                buffersCreated:
                    resourcesEnd.buffersCreated - resourcesStart.buffersCreated,
                buffersDestroyed:
                    resourcesEnd.buffersDestroyed -
                    resourcesStart.buffersDestroyed,
                bufferBytesCreated:
                    resourcesEnd.bufferBytesCreated -
                    resourcesStart.bufferBytesCreated,
                bufferBytesDestroyed:
                    resourcesEnd.bufferBytesDestroyed -
                    resourcesStart.bufferBytesDestroyed,
                liveTextureBytes: [...textureBytes.values()].reduce(
                    (sum, value) => sum + value,
                    0
                ),
                liveBufferBytes: [...bufferBytes.values()].reduce(
                    (sum, value) => sum + value,
                    0
                ),
            },
            heapBeforeGC: heap(),
            extra,
        }
    },
    memory() {
        return heap()
    },
    async lifecycle() {
        engine.dispose()
        textureBytes.clear()
        bufferBytes.clear()
        const disposed = !isEngineReady()
        await initEngine({
            canvas: document.getElementById('benchmark') as HTMLCanvasElement,
            pipeline: createAlbedoPipeline(),
        })
        const customStartupTextureBytes = [...textureBytes.values()].reduce(
            (sum, value) => sum + value,
            0
        )
        const scene = await createScene()
        grid(scene, 1)
        activeScene = scene
        engine.scene = scene
        engine.step(1 / 60)
        return {
            disposed,
            reinitialized: isEngineReady(),
            rendered: engine.scene === scene,
            customPipeline: renderer.pipeline.geometryVariant === 'unlit',
            defaultStartupTextureBytes,
            customStartupTextureBytes,
        }
    },
    async finish() {
        const scene = activeScene
        activeScene = undefined
        engine.scene = undefined
        await nextFrame()
        scene?.dispose()
        renderer.setPipeline(createDeferredPipeline())
        await nextFrame()
    },
}

instrument()
await initEngine({
    canvas: document.getElementById('benchmark') as HTMLCanvasElement,
})
const defaultStartupTextureBytes = [...textureBytes.values()].reduce(
    (sum, value) => sum + value,
    0
)
;(
    globalThis as unknown as { __wheezyBenchmark: typeof api }
).__wheezyBenchmark = api
console.log('Wheezy benchmark ready')
