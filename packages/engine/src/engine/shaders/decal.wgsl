alias float4 = vec4<f32>;
alias float3 = vec3<f32>;
alias float2 = vec2<f32>;

// Deferred decals: oriented boxes drawn between the geometry and the lighting
// pass, premultiplied-blended into the four G-buffer targets. The pass has NO
// depth attachment — a texture cannot be sampled and attached in the same pass
// — so depth is read here as a texture and every rejection happens in-shader.
//
// Channel bits must match DECAL_CHANNEL_* in Renderer/constants.ts. A channel
// whose bit is clear writes alpha 0, which leaves that target untouched under
// the `one / one-minus-src-alpha` blend.
const DECAL_CHANNEL_BASE_COLOR = 1u;
const DECAL_CHANNEL_NORMAL = 2u;
const DECAL_CHANNEL_ORM = 4u;
const DECAL_CHANNEL_EMISSION = 8u;

// cosine ramp past the angle-fade threshold (DECAL_ANGLE_FADE_RANGE in constants.ts)
const ANGLE_FADE_RANGE = 0.15;
// softens the box silhouette, in OBB units of the [-1,1] box
const EDGE_FADE_WIDTH = 0.03;

struct ViewParams {
    camera_projection_matrix: mat4x4<f32>,
    camera_view_matrix: mat4x4<f32>,
    camera_position: vec4f,
    ambient_light_color: vec4f,
    inverse_view_projection: mat4x4<f32>,
    camera_near: f32,
    camera_far: f32,
    cluster_tiles_x: u32,
    cluster_tiles_y: u32,
    viewport_width: u32,
    viewport_height: u32,
    exposure: f32,
    directional_light_count: u32,
    point_light_count: u32,
    spot_light_count: u32,
};

// per-draw decal index, selected through a dynamic bind-group offset (slot i
// of the index buffer holds the value i — the node-index/shadow-caster idiom)
struct DecalIndex {
    index: u32,
};

// must match DECAL_INSTANCE_FLOATS and the CPU writer in Renderer/DecalUploader
struct DecalInstance {
    world_to_decal: mat4x4<f32>,
    decal_to_world: mat4x4<f32>,
    base_color_factor: float4,
    // x = occlusion, y = roughness, z = metallic, w = emission intensity
    orm_factor: float4,
    emissive_factor: float4,
    // x = opacity (component opacity × lifetime fade), y = normalScale,
    // z = cos(angleFade), w = reserved
    params: float4,
    // x = channel mask
    flags: vec4<u32>,
};

struct DecalOutput {
    @location(0) albedo: float4,
    @location(1) normal: float4,
    @location(2) metallic_roughness: float4,
    @location(3) emission: float4,
};

@group(0) @binding(0)
var<uniform> view_params: ViewParams;

@group(1) @binding(0)
var<uniform> decal_index: DecalIndex;

@group(1) @binding(1)
var<storage, read> decal_instances: array<DecalInstance>;

@group(1) @binding(2)
var depth_texture: texture_depth_2d;

@group(2) @binding(0)
var base_color_texture: texture_2d<f32>;

@group(2) @binding(1)
var normal_texture: texture_2d<f32>;

@group(2) @binding(2)
var metallic_roughness_texture: texture_2d<f32>;

@group(2) @binding(3)
var emission_texture: texture_2d<f32>;

@group(2) @binding(4)
var decal_sampler: sampler;

// unit cube, 36 vertices wound CCW seen from outside — the pipeline culls FRONT
// faces, so exactly the far layer of the box rasterizes (one fragment per
// covered pixel; both layers would double-blend). Generated from vertex_index,
// so the decal pass needs no vertex buffer at all.
fn cube_corner(index: u32) -> float3 {
    let corners = array<float3, 8>(
        float3(-1.0, -1.0, -1.0),
        float3(1.0, -1.0, -1.0),
        float3(1.0, 1.0, -1.0),
        float3(-1.0, 1.0, -1.0),
        float3(-1.0, -1.0, 1.0),
        float3(1.0, -1.0, 1.0),
        float3(1.0, 1.0, 1.0),
        float3(-1.0, 1.0, 1.0)
    );
    let indices = array<u32, 36>(
        0u, 3u, 2u, 0u, 2u, 1u,
        4u, 5u, 6u, 4u, 6u, 7u,
        0u, 4u, 7u, 0u, 7u, 3u,
        1u, 2u, 6u, 1u, 6u, 5u,
        0u, 1u, 5u, 0u, 5u, 4u,
        3u, 7u, 6u, 3u, 6u, 2u
    );
    return corners[indices[index]];
}

@vertex
fn vertex_main(@builtin(vertex_index) vertex_index: u32) -> @builtin(position) float4 {
    let instance = decal_instances[decal_index.index];
    let corner = cube_corner(vertex_index);
    let view_projection = view_params.camera_projection_matrix * view_params.camera_view_matrix;
    return view_projection * instance.decal_to_world * float4(corner, 1.0);
}

fn world_from_depth(coords: vec2i, depth: f32, dims: float2) -> float3 {
    // WebGPU NDC: x/y in [-1,1] with y up, z in [0,1]; the framebuffer origin
    // is top-left, so y flips (the lighting pass does the same)
    let ndc = float3(
        (f32(coords.x) + 0.5) / dims.x * 2.0 - 1.0,
        1.0 - (f32(coords.y) + 0.5) / dims.y * 2.0,
        depth
    );
    let homogeneous = view_params.inverse_view_projection * float4(ndc, 1.0);
    return homogeneous.xyz / homogeneous.w;
}

/**
 * Geometric surface normal from neighbour depth taps. Deliberately explicit
 * textureLoads instead of dpdx/dpdy: this shader discards early, and naga
 * requires implicit derivatives to run in uniform control flow.
 */
fn surface_normal(coords: vec2i, dims: float2, center: float3) -> float3 {
    let max_coords = vec2i(dims) - vec2i(1);
    let right_coords = clamp(coords + vec2i(1, 0), vec2i(0), max_coords);
    let down_coords = clamp(coords + vec2i(0, 1), vec2i(0), max_coords);
    let p_right = world_from_depth(right_coords, textureLoad(depth_texture, right_coords, 0), dims);
    let p_down = world_from_depth(down_coords, textureLoad(depth_texture, down_coords, 0), dims);
    // framebuffer +y is down, so (down × right) points toward the camera for a
    // front-facing surface; the dot guard below makes the sign convention-proof
    var n = cross(p_down - center, p_right - center);
    let length_squared = dot(n, n);
    if (length_squared < 1e-14) {
        // silhouette edge or a clamped tap — try the opposite diagonal pair
        let left_coords = clamp(coords - vec2i(1, 0), vec2i(0), max_coords);
        let up_coords = clamp(coords - vec2i(0, 1), vec2i(0), max_coords);
        let p_left = world_from_depth(left_coords, textureLoad(depth_texture, left_coords, 0), dims);
        let p_up = world_from_depth(up_coords, textureLoad(depth_texture, up_coords, 0), dims);
        n = cross(p_up - center, p_left - center);
    }
    if (dot(n, n) < 1e-14) {
        return float3(0.0, 0.0, 0.0);
    }
    n = n * inverseSqrt(dot(n, n));
    let to_eye = view_params.camera_position.xyz - center;
    return select(-n, n, dot(n, to_eye) > 0.0);
}

@fragment
fn fragment_main(@builtin(position) position: float4) -> DecalOutput {
    var out: DecalOutput;
    out.albedo = float4(0.0);
    out.normal = float4(0.0);
    out.metallic_roughness = float4(0.0);
    out.emission = float4(0.0);

    let coords = vec2i(position.xy);
    let dims = float2(textureDimensions(depth_texture, 0));
    let depth = textureLoad(depth_texture, coords, 0);
    // sky / no geometry — nothing to receive a decal (matches the lighting
    // pass's own background early-out)
    if (depth >= 1.0) {
        discard;
    }

    let instance = decal_instances[decal_index.index];
    let world = world_from_depth(coords, depth, dims);

    // world → the decal's own [-1,1]³ box
    let local = (instance.world_to_decal * float4(world, 1.0)).xyz;
    if (abs(local.x) > 1.0 || abs(local.y) > 1.0 || abs(local.z) > 1.0) {
        discard;
    }

    // decal_to_world carries the box scale, so its columns normalize to the
    // world-space right / up / projection axes
    let right = normalize(instance.decal_to_world[0].xyz);
    let up = normalize(instance.decal_to_world[1].xyz);
    let forward = normalize(instance.decal_to_world[2].xyz);

    var geometric = surface_normal(coords, dims, world);
    if (dot(geometric, geometric) < 0.5) {
        // no usable depth gradient — fall back to the flat projection basis
        geometric = forward;
    }

    // surfaces turned away from the projection axis receive nothing; this is
    // what stops a box from painting the wall behind the object it was aimed at
    let facing = dot(geometric, forward);
    let angle_threshold = instance.params.z;
    if (facing < angle_threshold) {
        discard;
    }
    let angle_fade = smoothstep(
        angle_threshold,
        min(angle_threshold + ANGLE_FADE_RANGE, 1.0),
        facing
    );

    let uv = float2(local.x * 0.5 + 0.5, 0.5 - local.y * 0.5);

    // soft box border — hides the hard silhouette of the projected box
    let inset = 1.0 - max(abs(local.x), abs(local.y));
    let edge_fade = smoothstep(0.0, EDGE_FADE_WIDTH, inset);

    // SampleLevel with an explicit 0: decal textures ship a single mip level,
    // and the explicit form keeps sampling legal inside the discards above.
    let channels = instance.flags.x;
    let base = textureSampleLevel(base_color_texture, decal_sampler, uv, 0.0)
        * instance.base_color_factor;
    let mask = base.a * instance.params.x * angle_fade * edge_fade;
    if (mask <= 0.0) {
        discard;
    }

    if ((channels & DECAL_CHANNEL_BASE_COLOR) != 0u) {
        out.albedo = float4(base.rgb * mask, mask);
    }

    if ((channels & DECAL_CHANNEL_NORMAL) != 0u) {
        // build the receiver's tangent frame from the geometric normal and the
        // decal's right axis, so the decal's normal detail wraps the surface
        // instead of staying flat on the projection plane
        var tangent = right - dot(right, geometric) * geometric;
        if (dot(tangent, tangent) < 1e-8) {
            tangent = up - dot(up, geometric) * geometric;
        }
        tangent = normalize(tangent);
        let bitangent = cross(geometric, tangent);
        let sampled = textureSampleLevel(normal_texture, decal_sampler, uv, 0.0).rgb * 2.0 - 1.0;
        let scaled = float3(sampled.xy * instance.params.y, sampled.z);
        let decal_normal = normalize(mat3x3f(tangent, bitangent, geometric) * scaled);
        // the alpha channel carries the blend weight: the color blend is
        // premultiplied (one / one-minus-src-alpha) while the alpha blend is
        // (zero / one), so the target's own .a survives untouched
        out.normal = float4(decal_normal * mask, mask);
    }

    if ((channels & DECAL_CHANNEL_ORM) != 0u) {
        // the G-buffer packs occlusion in .r, roughness in .g, metallic in .b
        // (testShader.wgsl) and the decal map uses the same channel order
        let orm = textureSampleLevel(metallic_roughness_texture, decal_sampler, uv, 0.0);
        let value = float3(
            orm.r * instance.orm_factor.x,
            orm.g * instance.orm_factor.y,
            orm.b * instance.orm_factor.z
        );
        out.metallic_roughness = float4(value * mask, mask);
    }

    if ((channels & DECAL_CHANNEL_EMISSION) != 0u) {
        // emission blends additively, so no alpha term is needed
        let emissive = textureSampleLevel(emission_texture, decal_sampler, uv, 0.0);
        let value = emissive.rgb * instance.emissive_factor.rgb * instance.orm_factor.w;
        out.emission = float4(value * mask, 0.0);
    }

    return out;
}
