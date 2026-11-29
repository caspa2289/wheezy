override LUMA_ALPHA: u32 = 0u;

struct VertexOutput {
    @builtin(position) position: vec4f,
};

@group(1) @binding(0)
var color_texture: texture_2d<f32>;

@vertex
fn vertex_main(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
    let positions = array<vec2f, 3>(
        vec2f(-1.0, -1.0),
        vec2f(3.0, -1.0),
        vec2f(-1.0, 3.0)
    );
    return VertexOutput(vec4f(positions[vertex_index], 0.0, 1.0));
}

@fragment
fn fragment_main(in: VertexOutput) -> @location(0) vec4f {
    let color = textureLoad(color_texture, vec2i(in.position.xy), 0);
    if (LUMA_ALPHA == 1u) {
        let luma = dot(color.rgb, vec3f(0.2126, 0.7152, 0.0722));
        return vec4f(color.rgb, luma);
    }
    return color;
}
