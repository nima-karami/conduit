import { SCENE_SCALE, type SceneFactory, type SceneState } from '../scene';
import { createPainter } from '../scene-context';
import { freezeFrame, SCENE_FADE_S } from '../scene-fade';
import { BACKGROUNDS, type Background } from './backgrounds';

const EASE_PER_S = 5;
/** Less than one step of an 8-bit colour. */
const SAME = 1 / 512;

const fragment = ({ clocks, shader }: Background) => `#version 300 es
precision highp float;
uniform vec2 R;uniform float D;uniform float P[${clocks.length}];uniform float G;uniform vec3 C[5];out vec4 o;
float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
${shader}
void main(){vec2 S=R*D,p=(vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)-R*.5)*D;
o=vec4(mix(C[0],scene(p,S),G)+(hash(gl_FragCoord.xy)-.5)*.012,1.);}`;

/** The scene's clocks at a moment, each within half its period of zero, where floats are finest. */
export function clocksAt(background: Background, seconds: number, still = false): Float32Array {
  const time = still
    ? background.still
    : (background.start ?? background.still) + seconds * background.pace;
  return new Float32Array(
    background.clocks.map(({ rate, period }) => {
      const turned = time * rate;
      return turned - period * Math.round(turned / period);
    }),
  );
}

const FIRST = Object.keys(BACKGROUNDS)[0];
const idOf = ({ options }: SceneState) =>
  Object.hasOwn(BACKGROUNDS, options.background ?? '') ? options.background : FIRST;

function dyesOf({ dyes }: Background, colour: string | undefined): Float32Array {
  const hues = Object.hasOwn(dyes, colour ?? '') ? dyes[colour as string] : Object.values(dyes)[0];
  return new Float32Array(
    hues.flatMap((hue) => [0, 2, 4].map((at) => Number.parseInt(hue.slice(at, at + 2), 16) / 255)),
  );
}

/** The theme's drawn ground: one background at a time, in one colour of it. */
export const createLiquidNight: SceneFactory = (gl, first) => {
  let state = first;
  let id = idOf(first);
  let size: [number, number] | null = null;
  let picture = build();
  let last = 0;
  let time = 0;
  let paintedAt: { seconds: number; still: boolean } | undefined;
  let outgoing: ReturnType<typeof freezeFrame> | undefined;

  function build() {
    const of = BACKGROUNDS[id];
    const painter = createPainter(gl, fragment(of));
    const { at } = painter;
    const uniform = { R: at('R'), D: at('D'), P: at('P'), G: at('G'), C: at('C') };
    gl.uniform1f(uniform.D, 1 / SCENE_SCALE);
    if (size) gl.uniform2f(uniform.R, ...size);
    return { of, painter, uniform, dye: dyesOf(of, state.options.colour) };
  }

  function dropFade() {
    if (!outgoing) return;
    outgoing.dispose();
    outgoing = undefined;
    picture.painter.bind();
  }

  function switchTo(wanted: string) {
    let frozen: typeof outgoing;
    try {
      if (!state.still && size && paintedAt !== undefined) {
        // The browser may discard the default buffer after presenting it.
        paintFrame(paintedAt.seconds, paintedAt.still);
        frozen = freezeFrame(gl, ...size);
      }
    } finally {
      dropFade();
    }
    outgoing = frozen;
    picture.painter.dispose();
    id = wanted;
    picture = build();
    time = 0;
  }

  function paintFrame(at: number, still: boolean) {
    const { of, uniform, dye, painter } = picture;
    gl.uniform1fv(uniform.P, clocksAt(of, at, still));
    gl.uniform1f(uniform.G, of.glow);
    gl.uniform3fv(uniform.C, dye);
    painter.draw();
    if (outgoing && size) {
      outgoing.draw(...size, at);
      painter.bind();
    }
  }

  return {
    resize(width, height) {
      size = [width, height];
      gl.viewport(0, 0, width, height);
      gl.uniform2f(picture.uniform.R, width, height);
    },
    draw(seconds) {
      const passed = state.still ? 0 : Math.max(0, seconds - last);
      if (!state.still) last = seconds;
      const wanted = idOf(state);
      if (wanted !== id) switchTo(wanted);
      else time += passed;

      const { of, dye } = picture;
      const k = state.still ? 1 : 1 - Math.exp(-passed * EASE_PER_S);
      const to = dyesOf(of, state.options.colour);
      for (let i = 0; i < dye.length; i++) dye[i] += (to[i] - dye[i]) * k;
      paintedAt = { seconds: time, still: state.still };
      if (time >= SCENE_FADE_S) dropFade();
      paintFrame(paintedAt.seconds, paintedAt.still);
    },
    update(next) {
      state = next;
      if (state.still) dropFade();
    },
    settled: () =>
      idOf(state) === id &&
      !outgoing &&
      dyesOf(picture.of, state.options.colour).every(
        (value, i) => Math.abs(value - picture.dye[i]) < SAME,
      ),
    dispose() {
      outgoing?.dispose();
      picture.painter.dispose();
    },
  };
};
