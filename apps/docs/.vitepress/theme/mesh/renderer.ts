import { FRAGMENT_SHADER, VERTEX_SHADER } from './shaders.ts';
import { FLOATS_PER_VERTEX, trianglesOf } from './triangles.ts';

interface Frame {
  readonly time: number;
  readonly assembly: number;
  readonly scroll: number;
  readonly pointer: { readonly x: number; readonly y: number };
  readonly glow: number;
}

interface Size {
  readonly width: number;
  readonly height: number;
  readonly travel: number;
}

export interface MeshRenderer {
  readonly resize: (size: Size) => void;
  readonly draw: (frame: Frame) => void;
  readonly dispose: () => void;
}

const MAX_PIXEL_RATIO = 2;
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;
const ATTRIBUTES = [
  { name: 'a', size: 2, offset: 0 },
  { name: 'b', size: 2, offset: 2 },
  { name: 'c', size: 2, offset: 4 },
  { name: 'corner', size: 1, offset: 6 },
];

export function createMeshRenderer(
  canvas: HTMLCanvasElement,
): MeshRenderer | undefined {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    failIfMajorPerformanceCaveat: true,
  });
  const program = gl === null ? undefined : createProgram(gl);
  if (gl === null || program === undefined) {
    return undefined;
  }
  bindTriangles(gl, program);
  return rendererOf(canvas, gl, program);
}

function rendererOf(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): MeshRenderer {
  const uniform = (name: string): WebGLUniformLocation | null =>
    gl.getUniformLocation(program, name);
  const time = uniform('time');
  const assembly = uniform('assembly');
  const scroll = uniform('scroll');
  const pointer = uniform('pointer');
  const glow = uniform('glow');
  const size = uniform('size');
  let vertices = 0;

  return {
    resize: ({ width, height, travel }) => {
      const ratio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
      const cell = Math.min(Math.max(width / 13, 72), 120);
      const triangles = trianglesOf({ width, height: height + travel, cell });
      gl.bufferData(gl.ARRAY_BUFFER, triangles, gl.STATIC_DRAW);
      gl.uniform2f(size, width, height);
      vertices = triangles.length / FLOATS_PER_VERTEX;
    },
    draw: (frame) => {
      gl.uniform1f(time, frame.time);
      gl.uniform1f(assembly, frame.assembly);
      gl.uniform1f(scroll, frame.scroll);
      gl.uniform2f(pointer, frame.pointer.x, frame.pointer.y);
      gl.uniform1f(glow, frame.glow);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, vertices);
    },
    dispose: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | undefined {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, VERTEX_SHADER],
    [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
  ] as const;
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type);
    if (shader === null) {
      return undefined;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
    return undefined;
  }
  gl.useProgram(program);
  return program;
}

function bindTriangles(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  for (const { name, size, offset } of ATTRIBUTES) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(
      location,
      size,
      gl.FLOAT,
      false,
      FLOATS_PER_VERTEX * FLOAT_BYTES,
      offset * FLOAT_BYTES,
    );
  }
}
