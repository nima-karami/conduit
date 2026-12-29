import { BACKGROUNDS } from '../../../packages/client/themes/liquid-night/backgrounds';
import { createLiquidNight } from '../../../packages/client/themes/liquid-night/scene';
import { starHashGLSL } from '../../../packages/client/themes/liquid-night/star-hash';
import { SCENE_SCALE, stillName } from '../../../packages/client/themes/scene';
import { createPainter } from '../../../packages/client/themes/scene-context';
import { themeById } from '../../../packages/workspace/themes/registry';

type Look = { background: string; colour: string };

const offered = themeById('liquid-night').options.find(({ id }) => id === 'background');
if (!offered) throw new Error('Liquid Night has no background option');
const looks = offered.choices.flatMap(({ id: background, options }) => {
  const palette = options?.find(({ id }) => id === 'colour');
  if (!palette) throw new Error(`${background} has no colour option`);
  return palette.choices.map(({ id: colour }) => ({ background, colour }));
});

function withScene<T>(
  options: Look,
  still: boolean,
  inspect: (
    read: (seconds: number) => Uint8Array,
    gl: WebGL2RenderingContext,
    canvas: HTMLCanvasElement,
  ) => T,
): T {
  const name = stillName(options);
  const canvas = document.createElement('canvas');
  const width = Math.round(1440 * SCENE_SCALE);
  const height = Math.round(900 * SCENE_SCALE);
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error(`${name}: no WebGL2`);
  const scene = createLiquidNight(gl, { options, still });
  try {
    scene.resize(width, height);
    const pixels = new Uint8Array(width * height * 4);
    return inspect(
      (seconds) => {
        scene.draw(seconds);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const status = gl.getError();
        if (status !== gl.NO_ERROR)
          throw new Error(`${name}: WebGL error ${status} at ${seconds}s`);
        return pixels;
      },
      gl,
      canvas,
    );
  } finally {
    scene.dispose();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function checkBackgroundMotion(options: Look) {
  const {
    still,
    start = still,
    pace,
    clocks: [{ rate, period }],
  } = BACKGROUNDS[options.background];
  const phase = (start * rate) / period;
  const boundary = Math.floor(phase - 0.5) + 1.5;
  const wrap = ((boundary - phase) * period) / (rate * pace);
  return withScene(options, false, (read) => {
    const failures: string[] = [];
    for (const seconds of [Math.min(1.25, wrap / 2), wrap + 1 / 30]) {
      try {
        const pixels = read(seconds);
        // A constant shader still gets up to four levels of the app's dither.
        if (
          !pixels.some((value, index) => index % 4 !== 3 && Math.abs(value - pixels[index % 4]) > 4)
        )
          failures.push(`${stillName(options)}: flat picture at ${seconds}s`);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    return failures;
  });
}

// Written out here too, so a changed seed can't pass without a look at the saved pictures.
const STAR_SEED = 29;
const METEOR_SEED = 1475;

function hashInJs(x: number, y: number, seed: number): number {
  let value = Math.imul(x, 0x9e3779b9) ^ Math.imul(y, 0x85ebca6b) ^ seed;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return (value ^ (value >>> 16)) >>> 16;
}

function checkStarHash() {
  const canvas = document.createElement('canvas');
  const width = 401;
  const inputs = [
    (i: number) => [i, 1],
    (i: number) => [1, i + 7],
    (i: number) => [i, 5],
    (i: number) => [5, i + 7],
    (i: number) => [i - 200, 3],
    (i: number) => [i - 200, 8],
  ];
  canvas.width = width;
  canvas.height = inputs.length;
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw new Error('No WebGL2 for the Star Trails hash');
  const painter = createPainter(
    gl,
    `#version 300 es
precision highp float;
${starHashGLSL}
out vec4 o;
void main(){
  int i=int(gl_FragCoord.x), row=int(gl_FragCoord.y);
  ivec2 p=row==0?ivec2(i,1):row==1?ivec2(1,i+7):row==2?ivec2(i,5):
    row==3?ivec2(5,i+7):ivec2(i-200,row==4?3:8);
  uint bits=starHash(p,row<4?STAR_SEED:METEOR_SEED);
  o=vec4(float(bits>>8u)/255.,float(bits&255u)/255.,0.,1.);
}`,
  );
  try {
    gl.disable(gl.DITHER);
    painter.draw();
    const values = new Uint8Array(width * inputs.length * 4);
    gl.readPixels(0, 0, width, inputs.length, gl.RGBA, gl.UNSIGNED_BYTE, values);
    const status = gl.getError();
    if (status !== gl.NO_ERROR) throw new Error(`Star Trails hash WebGL error ${status}`);
    for (const [row, input] of inputs.entries()) {
      for (let i = 0; i < width; i++) {
        const [x, y] = input(i);
        const index = (row * width + i) * 4;
        const actual = values[index] * 256 + values[index + 1];
        const expected = hashInJs(x, y, row < 4 ? STAR_SEED : METEOR_SEED);
        if (actual !== expected)
          throw new Error(`Star Trails hash (${x}, ${y}): GPU ${actual}, JavaScript ${expected}`);
      }
    }
  } finally {
    painter.dispose();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function renderStill(options: Look) {
  return withScene(options, true, (read, gl, canvas) => {
    const pixels = read(0);
    const name = stillName(options);
    if (!pixels.some((value, index) => index % 4 !== 3 && value > 8))
      throw new Error(`${name}: black picture`);
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    const { width, height } = canvas;
    return { name, renderer, width, height, png: canvas.toDataURL('image/png').split(',')[1] };
  });
}

Object.assign(window, {
  createBackgroundScene: createLiquidNight,
  looks,
  checkBackgroundMotion,
  checkStarHash,
  renderStill,
});
