import { createPainter, type Painter } from './scene-context';

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D frame;
uniform vec2 size;
uniform float opacity;
out vec4 o;
void main(){o=vec4(texture(frame,gl_FragCoord.xy/size).rgb,opacity);}`;

export const SCENE_FADE_S = 0.7;

function opacityAt(progress: number): number {
  // The Canvas transition used the CSS ease-in-out curve (0.42, 0, 0.58, 1).
  let low = 0;
  let high = 1;
  for (let i = 0; i < 12; i++) {
    const t = (low + high) / 2;
    const x = 1.26 * t - 0.78 * t ** 2 + 0.52 * t ** 3;
    if (x < progress) low = t;
    else high = t;
  }
  const t = (low + high) / 2;
  return 1 - t * t * (3 - 2 * t);
}

export function freezeFrame(gl: WebGL2RenderingContext, width: number, height: number) {
  const texture = gl.createTexture();
  if (!texture) throw new Error('could not allocate the outgoing scene texture');
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, width, height, 0);
    const status = gl.getError();
    if (status !== gl.NO_ERROR) throw new Error(`Background transition WebGL error ${status}`);
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }
  let painter: Painter | undefined;

  return {
    draw(width: number, height: number, seconds: number) {
      if (painter) painter.bind();
      else painter = createPainter(gl, FRAGMENT);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(painter.at('frame'), 0);
      gl.uniform2f(painter.at('size'), width, height);
      gl.uniform1f(painter.at('opacity'), seconds === 0 ? 1 : opacityAt(seconds / SCENE_FADE_S));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      painter.draw();
      gl.disable(gl.BLEND);
    },
    dispose() {
      painter?.dispose();
      gl.deleteTexture(texture);
    },
  };
}
