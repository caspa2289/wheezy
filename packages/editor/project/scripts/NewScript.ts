import type {
    IGameObject,
    IScene,
    IScriptPropertyDefinition,
} from '@wheezy/engine'

export default class NewScript {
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
