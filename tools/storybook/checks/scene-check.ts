import { BACKGROUNDS } from '../../../packages/client/themes/liquid-night/backgrounds';
import { createLiquidNight } from '../../../packages/client/themes/liquid-night/scene';
import { SCENE_SCALE, stillName } from '../../../packages/client/themes/scene';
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
  withScene(options, false, (read) => {
    for (const seconds of [Math.min(1.25, wrap / 2), wrap + 1 / 30]) {
      const pixels = read(seconds);
      // A constant shader still gets up to four levels of the app's dither.
      if (
        !pixels.some((value, index) => index % 4 !== 3 && Math.abs(value - pixels[index % 4]) > 4)
      )
        throw new Error(`${stillName(options)}: flat picture at ${seconds}s`);
    }
  });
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
  renderStill,
});
