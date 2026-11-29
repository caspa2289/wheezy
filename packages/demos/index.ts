import {
    createAlbedoPipeline,
    createDeferredPipeline,
    engine,
    FullscreenEffectStage,
    initEngine,
    renderer,
} from '@wheezy/engine'
import { Demo0 } from './src/Demo0'
import { Demo1 } from './src/Demo1'
import { DemoRTC } from './src/DemoRTC'

const canvas = document.getElementById('webgpu-canvas') as HTMLCanvasElement

const initDebugControls = () => {
    const defaultOutputSource = 0
    const defaultScene = 1

    const debugContainer = document.getElementById(
        'debug-container'
    ) as HTMLDivElement

    const sceneSelector = document.getElementById(
        'scene-selector'
    ) as HTMLSelectElement

    const sceneOptions = [
        { label: 'Scene 1', value: 0 },
        { label: 'Scene 2', value: 1 },
        { label: 'RTC control demo', value: 2 },
    ]

    sceneOptions.forEach((item) => {
        const option = document.createElement('option')
        if (item.value === defaultScene) {
            option.selected = true
        }
        option.textContent = item.label
        option.value = String(item.value)
        sceneSelector.appendChild(option)
    })

    sceneSelector.addEventListener('change', (event) => {
        setScene(Number((event.target as HTMLSelectElement).value))
    })

    const outputSourceDropDown = document.createElement('select')
    outputSourceDropDown.addEventListener('change', (event) => {
        renderer.outputSource = Number(
            (event.target as HTMLSelectElement).value
        )
    })

    const outputOptions = [
        { label: 'Color', value: 0 },
        { label: 'Albedo', value: 1 },
        { label: 'Normal', value: 2 },
        { label: 'Metallic component', value: 3 },
        { label: 'Roughness component', value: 4 },
        { label: 'Occlusion component', value: 5 },
        { label: 'Emission', value: 6 },
        { label: 'Depth', value: 7 },
    ]

    outputOptions.forEach((item) => {
        const option = document.createElement('option')
        if (item.value === defaultOutputSource) {
            option.selected = true
        }
        option.textContent = item.label
        option.value = String(item.value)
        outputSourceDropDown.appendChild(option)
    })

    const pipelineSelector = document.createElement('select')
    pipelineSelector.append(
        new Option('Deferred lighting', 'deferred'),
        new Option('Albedo only', 'albedo')
    )
    const effectButton = document.createElement('button')
    effectButton.textContent = 'Toggle damage flash'
    effectButton.type = 'button'
    const damageFlash = new FullscreenEffectStage({
        id: 'demo-damage-flash',
        input: 'scene.hdr',
        output: 'scene.hdr',
        shader: `
            fn effect_main(uv: vec2f, color: vec4f) -> vec4f {
                let edge = smoothstep(0.25, 0.7, distance(uv, vec2f(0.5)));
                return vec4f(color.rgb + vec3f(edge * 0.8, 0.0, 0.0), color.a);
            }
        `,
    })
    effectButton.addEventListener('click', () => {
        if (renderer.pipeline.has(damageFlash.id)) {
            renderer.pipeline.remove(damageFlash.id)
        } else {
            renderer.pipeline.add(damageFlash, { before: 'tonemap' })
        }
    })
    pipelineSelector.addEventListener('change', () => {
        const albedo = pipelineSelector.value === 'albedo'
        if (albedo && renderer.pipeline.has(damageFlash.id)) {
            renderer.pipeline.remove(damageFlash.id)
        }
        effectButton.disabled = albedo
        renderer.setPipeline(
            albedo ? createAlbedoPipeline() : createDeferredPipeline()
        )
    })

    renderer.outputSource = defaultOutputSource
    setScene(defaultScene)

    debugContainer.append(outputSourceDropDown, pipelineSelector, effectButton)
}

const setScene = async (index: number) => {
    const loader = document.getElementById('loader') as HTMLDivElement

    switch (index) {
        case 0: {
            loader.style.display = 'block'
            engine.scene = undefined
            const scene = new Demo0()
            await scene.init()

            engine.scene = scene
            loader.style.display = 'none'
            engine.render()

            break
        }
        case 1: {
            loader.style.display = 'block'
            engine.scene = undefined
            const scene = new Demo1()
            await scene.init()

            engine.scene = scene
            loader.style.display = 'none'
            engine.render()
            break
        }
        case 2: {
            loader.style.display = 'block'
            engine.scene = undefined
            const scene = new DemoRTC()
            await scene.init()

            engine.scene = scene
            loader.style.display = 'none'
            engine.render()
            break
        }
    }
}

const run = async () => {
    await initEngine({ canvas, autoResize: true })

    initDebugControls()
}

run()
