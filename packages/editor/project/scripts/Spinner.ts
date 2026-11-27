import type {
    IGameObject,
    IScene,
    IScriptPropertyDefinition,
} from '@wheezy/engine'

export default class Spinner {
    static properties = {
        speed: {
            kind: 'number',
            default: 45,
            min: -360,
            max: 360,
            step: 1,
        },
    } satisfies Record<string, IScriptPropertyDefinition>

    gameObject!: IGameObject
    scene!: IScene
    speed!: number

    onUpdate(dt: number): void {
        this.gameObject.transform.rotateDegreesEuler({ y: this.speed * dt })
    }
}
