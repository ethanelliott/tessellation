export const VERTEX_SHADER = `#version 300 es
in vec2 a;
in vec2 b;
in vec2 c;
in float corner;

uniform vec2 size;
uniform vec2 pointer;
uniform float reach;
uniform float time;
uniform float assembly;

flat out vec3 color;

float random(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

float unit() {
  return clamp(size.x / 14.0, 58.0, 124.0);
}

vec3 fold(vec2 p) {
  vec2 q = p / unit();
  float waves = sin(q.x * 0.62 - q.y * 0.35 + time * 0.22) * 0.62
    + sin(q.x * 0.31 + q.y * 0.74 - time * 0.17) * 0.48;
  float crease = (random(p) - 0.5) * 0.72 + 0.1 * sin(time * 0.6 + random(p.yx) * 6.283);
  return vec3(p, (waves + crease) * unit());
}

float fitted(vec2 place, float seed) {
  float wide = (place.x - 0.55 - 0.1 * place.y * place.y - 0.03 * sin(place.y * 7.0)) / 0.17;
  wide = min(wide, (1.0 - place.y) / 0.16 + 0.1);
  float narrow = (0.8 - place.y - 0.14 * sin(place.x * 5.0 + 0.6)) / 0.4;
  return (size.x < 960.0 ? narrow : wide) + (seed - 0.5) * 0.55;
}

mat3 turn(vec3 axis, float angle) {
  float s = sin(angle);
  float c = cos(angle);
  vec3 t = (1.0 - c) * axis;
  return mat3(
    t.x * axis + vec3(c, s * axis.z, -s * axis.y),
    t.y * axis + vec3(-s * axis.z, c, s * axis.x),
    t.z * axis + vec3(s * axis.y, -s * axis.x, c)
  );
}

vec3 palette(float light) {
  vec3 shade = mix(vec3(0.02, 0.03, 0.2), vec3(0.02, 0.16, 0.5), smoothstep(0.0, 0.3, light));
  shade = mix(shade, vec3(0.0, 0.42, 0.72), smoothstep(0.24, 0.5, light));
  shade = mix(shade, vec3(0.33, 0.71, 0.88), smoothstep(0.46, 0.7, light));
  shade = mix(shade, vec3(0.81, 0.91, 0.97), smoothstep(0.66, 0.86, light));
  return mix(shade, vec3(1.0), smoothstep(0.84, 1.02, light));
}

void main() {
  vec3 corners[3] = vec3[3](fold(a), fold(b), fold(c));
  vec3 center = (corners[0] + corners[1] + corners[2]) / 3.0;
  vec3 normal = normalize(cross(corners[1] - corners[0], corners[2] - corners[0]));
  vec2 place = center.xy / size;
  float seed = random(a + b * 0.5 + c * 0.25);
  float other = random(c + a * 0.5);

  float fit = fitted(place, seed);
  float arrival = clamp((assembly - 0.1 - 0.9 * distance(place, vec2(1.0, 0.0)) - 0.3 * other) / 0.9, 0.0, 1.0);
  float away = pow(1.0 - arrival, 3.0);
  vec2 toPointer = center.xy - pointer;
  float nudge = reach * exp(-dot(toPointer, toPointer) / (unit() * unit() * 3.2));
  float loose = 1.0 - smoothstep(0.0, 1.0, fit);
  float apart = loose + away + nudge * 0.34;

  vec3 axis = normalize(vec3(seed - 0.5, other - 0.5, 0.35 * (random(b) - 0.5)) + 0.001);
  float angle = apart * (0.9 + 1.5 * other) + loose * 0.35 * sin(time * 0.5 + seed * 6.283);
  mat3 rotation = turn(axis, angle);
  float scale = (1.0 - 0.58 * loose) * smoothstep(-0.55, -0.1, fit) * smoothstep(0.0, 0.35, arrival);
  vec3 local = rotation * (corners[int(corner)] - center) * scale;

  vec2 drift = loose * vec2(-0.5 - 0.9 * seed, 1.4 * (other - 0.5)) * unit() * 0.8;
  drift += loose * unit() * 0.12 * vec2(sin(time * 0.4 + seed * 9.0), cos(time * 0.33 + other * 9.0));
  drift += away * vec2(1.2 - 3.0 * seed, 2.4 * (other - 0.3)) * unit() * 2.2;
  drift += nudge * normalize(toPointer + 0.001) * unit() * 0.22;

  vec3 facing = rotation * normal;
  facing *= sign(facing.z + 0.0001);
  vec3 sun = normalize(vec3(0.62 + 0.1 * sin(time * 0.2), -0.6, 0.52));
  float light = dot(facing, sun) * 0.84 + 0.04;
  light += 0.3 * (place.x - 0.7) - 0.24 * (place.y - 0.4) + nudge * 0.12;
  light *= mix(0.3, 1.0, smoothstep(70.0, 210.0, center.y));
  color = palette(clamp(light, 0.0, 1.05));

  float depth = 1.0 + clamp(apart, 0.0, 1.0) * local.z / (unit() * 5.0);
  vec2 position = center.xy + drift + local.xy * depth;
  gl_Position = vec4(position / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `#version 300 es
precision mediump float;

flat in vec3 color;
out vec4 pixel;

void main() {
  pixel = vec4(color, 1.0);
}
`;
