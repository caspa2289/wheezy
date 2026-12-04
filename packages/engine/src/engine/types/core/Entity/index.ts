export enum EntityTypes {
    gameObject = 'gameObject',
    mesh = 'mesh',
    material = 'material',
    transform = 'transform',
    collider = 'collider',
    rigidBody = 'rigidBody',
    decal = 'decal',
    light = 'light',
    animator = 'animator',
    script = 'script',
    audioListener = 'audioListener',
    audioSource = 'audioSource',
}

export type EntityType = keyof typeof EntityTypes

export type EntityID = string

export interface IEntity<T extends Partial<EntityType>> {
    id: EntityID
    type: T
}
