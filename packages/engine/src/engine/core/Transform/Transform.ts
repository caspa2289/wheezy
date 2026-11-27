import { mat4, type Mat4, vec3, type Vec3, vec4, type Vec4 } from 'wgpu-matrix'
import {
    EntityTypes,
    type IGameObject,
    type IPropertySchema,
    type IRotateRadiansProps,
    type TransformationMatrix,
} from '../../types'
import { type ITransform } from '../../types'
import { Stuff } from '../../../utils/Stuff'
import { Component } from '../Component'

export class Transform
    extends Component<EntityTypes.transform>
    implements ITransform
{
    matrix: TransformationMatrix

    #position: Float32Array

    constructor(parent: IGameObject, matrix?: TransformationMatrix) {
        super(parent, EntityTypes.transform)
        this.matrix = matrix ? mat4.copy(matrix) : mat4.identity()
        this.#position = new Float32Array(this.matrix.buffer, 4 * 12, 4)
    }

    get position() {
        return this.#position
    }

    set position(value: Vec4) {
        vec4.copy(value, this.#position)
    }

    scale(value: Vec3) {
        mat4.scale(this.matrix, value, this.matrix)
    }

    translate(value: Vec3) {
        this.#position = vec3.copy(value, this.#position)
    }

    rotateRadians({ x, y, z }: IRotateRadiansProps) {
        const newMatrix = mat4.copy(this.matrix)

        x && mat4.rotateX(newMatrix, x, newMatrix)
        y && mat4.rotateY(newMatrix, y, newMatrix)
        z && mat4.rotateZ(newMatrix, z, newMatrix)

        mat4.copy(newMatrix, this.matrix)
    }

    rotateDegreesEuler({ x, y, z }: IRotateRadiansProps) {
        const degreeToRad = 0.01745329252
        this.rotateRadians({
            x: (x ?? 0) * degreeToRad,
            y: (y ?? 0) * degreeToRad,
            z: (z ?? 0) * degreeToRad,
        })
    }

    /**
     * Decomposed T/R/S property schemas for editor inspectors. All three are
     * LOCAL (parent-relative) values, and labeled as such. Rotation is XYZ
     * euler in DEGREES (the `rotateDegreesEuler` convention: the matrix's
     * rotation part is Rx·Ry·Rz); setting rotation or scale recomposes the
     * whole matrix in place (never reassigning `matrix` — the position view
     * aliases its buffer).
     */
    override describe(): IPropertySchema[] {
        return [
            {
                key: 'position',
                label: 'Local Position',
                kind: 'vec3',
                get: () => vec3.clone(this.#position as unknown as Vec3),
                set: (value) => {
                    vec3.copy(value as Vec3, this.#position)
                },
            },
            {
                key: 'rotation',
                label: 'Local Rotation (°)',
                kind: 'vec3',
                get: () => this.#eulerDegrees(),
                set: (value) => {
                    this.#compose(value as Vec3, this.#scaleVec())
                },
            },
            {
                key: 'scale',
                label: 'Local Scale',
                kind: 'vec3',
                get: () => this.#scaleVec(),
                set: (value) => {
                    this.#compose(this.#eulerDegrees(), value as Vec3)
                },
            },
        ]
    }

    /** column norms of the basis — the per-axis scale (0 on degenerate axes) */
    #scaleVec(): Vec3 {
        const m = this.matrix
        return vec3.create(
            Math.hypot(m[0]!, m[1]!, m[2]!),
            Math.hypot(m[4]!, m[5]!, m[6]!),
            Math.hypot(m[8]!, m[9]!, m[10]!)
        )
    }

    /** euler XYZ degrees of the scale-normalized rotation part */
    #eulerDegrees(): Vec3 {
        const m = this.matrix
        const sx = Math.hypot(m[0]!, m[1]!, m[2]!)
        const sy = Math.hypot(m[4]!, m[5]!, m[6]!)
        const sz = Math.hypot(m[8]!, m[9]!, m[10]!)
        let source = m as Mat4
        if (sx > 0 && sy > 0 && sz > 0) {
            source = mat4.copy(m) as Mat4
            source[0] = m[0]! / sx
            source[1] = m[1]! / sx
            source[2] = m[2]! / sx
            source[4] = m[4]! / sy
            source[5] = m[5]! / sy
            source[6] = m[6]! / sy
            source[8] = m[8]! / sz
            source[9] = m[9]! / sz
            source[10] = m[10]! / sz
        }
        const euler = Stuff.extractEulerRotation(source)
        const radToDeg = 180 / Math.PI
        return vec3.create(
            euler[0]! * radToDeg,
            euler[1]! * radToDeg,
            euler[2]! * radToDeg
        )
    }

    /** matrix = translation × (Rx·Ry·Rz) × scaling, written in place */
    #compose(eulerDegrees: Vec3, scale: Vec3) {
        const degToRad = Math.PI / 180
        const rotation = mat4.identity()
        mat4.rotateX(rotation, eulerDegrees[0]! * degToRad, rotation)
        mat4.rotateY(rotation, eulerDegrees[1]! * degToRad, rotation)
        mat4.rotateZ(rotation, eulerDegrees[2]! * degToRad, rotation)
        const translation = mat4.translation(
            vec3.create(
                this.#position[0]!,
                this.#position[1]!,
                this.#position[2]!
            )
        )
        mat4.copy(
            mat4.multiply(
                translation,
                mat4.multiply(rotation, mat4.scaling(scale))
            ),
            this.matrix
        )
    }
}
