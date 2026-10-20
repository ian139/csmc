#version 150

// CS-style weapon shine: vanilla entity-cutout diffuse plus GGX specular from the two item lights,
// a sky/ground environment reflection and the paint's pearlescent hue shift by view angle.
// Every added term is multiplied by the Minecraft lightmap, so finishes never glow in the dark.

#moj_import <fog.glsl>

uniform sampler2D Sampler0;

uniform vec4 ColorModulator;
uniform float FogStart;
uniform float FogEnd;
uniform vec4 FogColor;
uniform mat4 ProjMat;
// x roughness, y metalness, z pearlescence (0..1), w strength.
uniform vec4 ShineParams;

in float vertexDistance;
in vec4 vertexColor;
in vec4 rawColor;
in vec4 lightMapColor;
in vec4 overlayColor;
in vec2 texCoord0;
in vec3 viewPos;
in vec3 viewNormal;
in vec3 viewLight0;
in vec3 viewLight1;

out vec4 fragColor;

const vec3 SKY = vec3(0.62, 0.72, 0.86);
const vec3 HORIZON = vec3(0.95, 0.93, 0.88);
const vec3 GROUND = vec3(0.16, 0.14, 0.12);

vec3 hueRotate(vec3 color, float angle) {
    const mat3 toYiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
    const mat3 toRgb = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
    vec3 yiq = toYiq * color;
    float c = cos(angle), s = sin(angle);
    yiq.yz = vec2(yiq.y * c - yiq.z * s, yiq.y * s + yiq.z * c);
    return clamp(toRgb * yiq, 0.0, 1.0);
}

float ggx(float nDotH, float alpha) {
    float a2 = alpha * alpha;
    float d = nDotH * nDotH * (a2 - 1.0) + 1.0;
    return a2 / (3.14159265 * d * d);
}

vec3 specular(vec3 n, vec3 v, vec3 l, vec3 f0, float alpha) {
    float nDotL = dot(n, l);
    if (nDotL <= 0.0) return vec3(0.0);
    vec3 h = normalize(l + v);
    float nDotV = max(dot(n, v), 0.05);
    float k = alpha * 0.5;
    float visibility = 0.25 / ((nDotL * (1.0 - k) + k) * (nDotV * (1.0 - k) + k));
    vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - max(dot(h, v), 0.0), 5.0);
    return min(ggx(max(dot(n, h), 0.0), alpha) * visibility * nDotL, 8.0) * fresnel;
}

void main() {
    vec4 texel = texture(Sampler0, texCoord0);
    if (texel.a * rawColor.a < 0.1) discard;
    vec4 color = texel * vertexColor * ColorModulator;

    float roughness = ShineParams.x;
    float metalness = ShineParams.y;
    float strength = ShineParams.w;
    // Orthographic projections (GUI) look straight down -Z; perspective ones from the eye.
    vec3 v = ProjMat[3][3] == 1.0 ? vec3(0.0, 0.0, 1.0) : normalize(-viewPos);
    vec3 n = normalize(viewNormal);
    if (dot(n, v) < 0.0) n = -n;
    float nDotV = max(dot(n, v), 0.0);

    vec3 albedo = texel.rgb * rawColor.rgb;
    albedo = hueRotate(albedo, ShineParams.z * (1.0 - nDotV) * 2.4);
    color.rgb = mix(color.rgb, hueRotate(color.rgb, ShineParams.z * (1.0 - nDotV) * 2.4), step(0.001, ShineParams.z));
    vec3 f0 = mix(vec3(0.04), albedo, metalness);
    float alpha = max(roughness * roughness, 0.002);

    vec3 light = specular(n, v, normalize(viewLight0), f0, alpha) + 0.6 * specular(n, v, normalize(viewLight1), f0, alpha);
    vec3 r = reflect(-v, n);
    vec3 environment = r.y >= 0.0 ? mix(HORIZON, SKY, sqrt(r.y)) : mix(HORIZON, GROUND, sqrt(-r.y));
    vec3 envFresnel = f0 + (max(vec3(1.0 - roughness), f0) - f0) * pow(1.0 - nDotV, 5.0);
    vec3 reflection = environment * envFresnel * (1.0 - roughness * 0.85);

    // Metals have no diffuse body colour; keep a little so vanilla shading still reads.
    color.rgb *= 1.0 - metalness * 0.6;
    color.rgb += strength * (light * 0.9 + reflection * 0.55) * ColorModulator.rgb;
    color.rgb = mix(overlayColor.rgb, color.rgb, overlayColor.a);
    color *= lightMapColor;
    fragColor = linear_fog(color, vertexDistance, FogStart, FogEnd, FogColor);
}
