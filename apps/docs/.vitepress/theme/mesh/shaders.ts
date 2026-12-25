export const VERTEX_SHADER = `#version 300 es
in vec2 a;
in vec2 b;
in vec2 c;
in float corner;

uniform vec2 size;
uniform vec2 pointer;
uniform float glow;
uniform float scroll;
uniform float time;
uniform float assembly;

flat out vec3 color;
out vec3 edges;
out float nearPointer;

float random(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

float pull(vec2 p) {
  vec2 away = p - vec2(0.0, scroll) - pointer;
  return glow * exp(-dot(away, away) / 52000.0);
}

vec3 lift(vec2 p) {
  vec2 drift = 13.0 * vec2(
    sin(time * 0.42 + p.y * 0.013 + p.x * 0.007),
    cos(time * 0.36 + p.x * 0.011 - p.y * 0.005)
  );
  float waves = sin(p.x * 0.0046 + time * 0.31) * cos(p.y * 0.0052 - time * 0.24)
    + 0.6 * sin((p.x + p.y) * 0.0083 + time * 0.38);
  return vec3(p + drift, waves * 52.0 + pull(p) * 85.0);
}

vec3 palette(float light) {
  vec3 shade = mix(vec3(0.016, 0.027, 0.098), vec3(0.027, 0.125, 0.4), smoothstep(0.0, 0.42, light));
  shade = mix(shade, vec3(0.0, 0.42, 0.72), smoothstep(0.38, 0.72, light));
  return mix(shade, vec3(0.42, 0.78, 0.94), smoothstep(0.7, 1.1, light));
}

vec2 assembled(vec2 p, vec2 center) {
  float seed = random(center);
  float delay = 0.55 * distance(center / size, vec2(0.8, 0.15)) + 0.18 * seed;
  float part = clamp((assembly - delay) / 0.62, 0.0, 1.0);
  float left = pow(1.0 - part, 3.0);
  float angle = left * (seed - 0.5) * 5.0;
  mat2 turn = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
  vec2 from = center + left * 160.0 * vec2(seed - 0.5, random(center.yx) - 0.2);
  return from + turn * (p - center) * (1.0 - left);
}

void main() {
  vec3 first = lift(a);
  vec3 second = lift(b);
  vec3 third = lift(c);
  vec3 center = (first + second + third) / 3.0;
  vec3 normal = normalize(cross(second - first, third - first));
  vec2 sun = vec2(cos(time * 0.17), sin(time * 0.17) * 0.6 - 0.5);

  float reach = pull((a + b + c) / 3.0);
  vec2 place = (center.xy - vec2(0.0, scroll)) / size;
  float corners = smoothstep(0.35, 1.25, place.x * 0.75 + place.y * 0.55);
  float sweep = fract(time * 0.045) * 3.2 - 0.6;
  float sheen = exp(-pow((place.x + place.y * 0.5 - sweep) * 4.5, 2.0));
  float light = 0.27 + dot(normal.xy, sun) * 0.6 + (random(a + c) - 0.5) * 0.18;
  light += corners * 0.42 + sheen * mix(0.1, 0.3, clamp(place.x, 0.0, 1.0));
  color = palette(clamp(light, 0.04, 1.05) + reach * 0.2);

  edges = vec3(corner == 0.0, corner == 1.0, corner == 2.0);
  nearPointer = pull(corner == 0.0 ? a : corner == 1.0 ? b : c);

  vec2 position = corner == 0.0 ? first.xy : corner == 1.0 ? second.xy : third.xy;
  position = assembled(position, center.xy) - vec2(0.0, scroll);
  gl_Position = vec4(position / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;

flat in vec3 color;
in vec3 edges;
in float nearPointer;
out vec4 pixel;

void main() {
  vec3 distances = edges / fwidth(edges);
  float edge = 1.0 - smoothstep(0.0, 1.4, min(distances.x, min(distances.y, distances.z)));
  float strength = 0.07 + 0.6 * nearPointer;
  pixel = vec4(mix(color, vec3(0.62, 0.89, 1.0), edge * strength), 1.0);
}
`;
