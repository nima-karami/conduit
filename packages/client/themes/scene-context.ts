import { softwareRenderer } from '../rendering-mode';

const CONTEXT: WebGLContextAttributes = {
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: 'low-power',
  failIfMajorPerformanceCaveat: true,
};

/** Throws where there is no GPU to draw with: a page that would only draw slowly draws nothing. */
export function openContext(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  alpha: boolean,
  onLost: () => void,
): WebGL2RenderingContext {
  canvas.addEventListener('webglcontextlost', onLost);
  const gl = canvas.getContext('webgl2', { ...CONTEXT, alpha }) as WebGL2RenderingContext | null;
  if (!gl) throw new Error('no WebGL2');
  const software = softwareRenderer(gl);
  if (software) throw new Error(`software renderer: ${software}`);
  return gl;
}

export interface Painter {
  at(name: string): WebGLUniformLocation | null;
  bind(): void;
  draw(): void;
  dispose(): void;
}

const VERTEX = `#version 300 es
in vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;

/** A picture that is one fragment shader over the whole canvas. */
export const createPainter = (gl: WebGL2RenderingContext, fragment: string): Painter => {
  const program = gl.createProgram();
  const shaders = [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ].map(([type, source]) => {
    const shader = gl.createShader(type as number) as WebGLShader;
    gl.shaderSource(shader, source as string);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(`shader: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(`program: ${gl.getProgramInfoLog(program)}`);
  // One triangle that covers the whole canvas.
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'p');
  const bindProgram = gl.useProgram.bind(gl);
  function bind() {
    bindProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  }
  bind();
  return {
    at: (name) => gl.getUniformLocation(program, name),
    bind,
    draw: () => gl.drawArrays(gl.TRIANGLES, 0, 3),
    dispose() {
      // WebGL defers deleting a program while it is current.
      bindProgram(null);
      for (const shader of shaders) gl.deleteShader(shader);
      gl.deleteProgram(program);
      gl.deleteBuffer(buffer);
    },
  };
};
