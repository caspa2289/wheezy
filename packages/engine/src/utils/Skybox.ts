import { type Vec3 } from 'wgpu-matrix'
import { type TSkyboxBitmaps } from '../engine/types'

const clampChannel = (value: number) =>
    Math.round(Math.min(1, Math.max(0, value)) * 255)

const solidCache = new Map<string, Promise<TSkyboxBitmaps>>()

export async function createSolidSkybox(color: Vec3): Promise<TSkyboxBitmaps> {
    const rgba = [
        clampChannel(color[0]!),
        clampChannel(color[1]!),
        clampChannel(color[2]!),
        255,
    ]
    const key = rgba.join(':')
    const cached = solidCache.get(key)
    if (cached) {
        return cached
    }
    const image = new ImageData(1, 1)
    image.data.set(rgba)
    const loading = createImageBitmap(image).then(
        (bitmap) =>
            [bitmap, bitmap, bitmap, bitmap, bitmap, bitmap] as TSkyboxBitmaps
    )
    solidCache.set(key, loading)
    try {
        return await loading
    } catch (error) {
        solidCache.delete(key)
        throw error
    }
}

export async function createGradientSkybox(
    topColor: Vec3,
    bottomColor: Vec3,
    size = 64
): Promise<TSkyboxBitmaps> {
    const faces = Array.from({ length: 6 }, () => new ImageData(size, size))
    const inverseSize = 1 / Math.max(1, size - 1)

    for (let face = 0; face < 6; face++) {
        const image = faces[face]!
        for (let y = 0; y < size; y++) {
            const v = y * inverseSize * 2 - 1
            for (let x = 0; x < size; x++) {
                let directionY: number
                switch (face) {
                    case 0:
                    case 1:
                        directionY = -v
                        break
                    case 2:
                        directionY = 1
                        break
                    case 3:
                        directionY = -1
                        break
                    default:
                        directionY = -v
                        break
                }
                const t = (directionY + 1) * 0.5
                const offset = (y * size + x) * 4
                for (let channel = 0; channel < 3; channel++) {
                    image.data[offset + channel] = clampChannel(
                        bottomColor[channel]! * (1 - t) + topColor[channel]! * t
                    )
                }
                image.data[offset + 3] = 255
            }
        }
    }

    return (await Promise.all(
        faces.map((image) => createImageBitmap(image))
    )) as TSkyboxBitmaps
}
