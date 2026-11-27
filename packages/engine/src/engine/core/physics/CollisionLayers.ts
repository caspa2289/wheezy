import { type ICollisionLayerMask } from '../../types'

/**
 * Named collision-layer bits. Membership and filter masks share this 16-bit
 * space; a contact happens when each collider's filter accepts the other's
 * membership (Rapier semantics).
 */
export const PhysicsLayer = {
    DEFAULT: 0x0001,
    /** static world geometry: ground, walls */
    WORLD: 0x0002,
    PLAYER: 0x0004,
    DEBRIS: 0x0008,
    /**
     * tooling-only layer (visual editors): pick proxies and other editor
     * helpers are members of EDITOR and filter EDITOR only, so editor ray
     * picks never hit game colliders and game raycasts never hit proxies
     */
    EDITOR: 0x0010,
    /**
     * tooling-only layer for gizmo-anchored pick targets (visual editors):
     * pickers raycast it with priority over EDITOR so a gizmo always wins
     * against scene geometry it visually overlaps
     */
    GIZMO: 0x0020,
    /** every layer — the default mask for both membership and filter */
    ALL: 0xffff,
} as const

/** default mask: member of everything, collides with everything */
export const DEFAULT_COLLISION_LAYERS: ICollisionLayerMask = {
    membership: PhysicsLayer.ALL,
    filter: PhysicsLayer.ALL,
}

/** packs a layer mask into Rapier's collision-groups u32 */
export function packCollisionLayers({
    membership,
    filter,
}: ICollisionLayerMask): number {
    // >>> 0: the membership bits land in the sign bit for high layers, and
    // the packed value must stay an unsigned 32-bit pattern
    return (((membership & 0xffff) << 16) | (filter & 0xffff)) >>> 0
}
