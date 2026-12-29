import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { loadPlaywright } from '../../test/e2e/load-playwright.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = join(root, 'packages/client/themes/liquid-night/stills');
const limit = 40_000;
export const swiftShaderArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

export async function loadBackgroundRenderer(page) {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { BACKGROUNDS } from './packages/client/themes/liquid-night/backgrounds';
        import { createLiquidNight } from './packages/client/themes/liquid-night/scene';
        import { SCENE_SCALE, stillName } from './packages/client/themes/scene';
        import { themeById } from './packages/workspace/themes/registry';

        window.createBackgroundScene = createLiquidNight;
        const offered = themeById('liquid-night').options.find(({ id }) => id === 'background');
        window.looks = offered.choices.flatMap(({ id: background, options }) =>
          options.find(({ id }) => id === 'colour').choices.map(({ id: colour }) => ({
            background,
            colour,
          })),
        );

        window.checkBackgroundMotion = (options) => {
          const { still, start = still, pace, clocks: [{ rate, period }] } =
            BACKGROUNDS[options.background];
          const phase = start * rate / period;
          const boundary = Math.floor(phase - .5) + 1.5;
          const wrap = (boundary - phase) * period / (rate * pace);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(1440 * SCENE_SCALE);
          canvas.height = Math.round(900 * SCENE_SCALE);
          const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
          const name = stillName(options);
          if (!gl) throw new Error(name + ': no WebGL2');
          const scene = createLiquidNight(gl, { options, still: false });
          try {
            const { width, height } = canvas;
            scene.resize(width, height);
            const pixels = new Uint8Array(width * height * 4);
            for (const seconds of [Math.min(1.25, wrap / 2), wrap + 1 / 30]) {
              scene.draw(seconds);
              gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
              const status = gl.getError();
              if (status !== gl.NO_ERROR)
                throw new Error(name + ': WebGL error ' + status + ' at ' + seconds + 's');
              // A constant shader still gets up to four levels of the app's dither.
              if (!pixels.some((value, index) =>
                index % 4 !== 3 && Math.abs(value - pixels[index % 4]) > 4))
                throw new Error(name + ': flat picture at ' + seconds + 's');
            }
          } finally {
            scene.dispose();
            gl.getExtension('WEBGL_lose_context')?.loseContext();
          }
        };

        window.renderStill = (options) => {
          const name = stillName(options);
          const width = Math.round(1440 * SCENE_SCALE);
          const height = Math.round(900 * SCENE_SCALE);
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
          if (!gl) throw new Error(name + ': no WebGL2');
          const scene = createLiquidNight(gl, { options, still: true });
          try {
            scene.resize(width, height);
            scene.draw(0);
            const pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const status = gl.getError();
            if (status !== gl.NO_ERROR) throw new Error(name + ': WebGL error ' + status);
            if (!pixels.some((value, index) => index % 4 !== 3 && value > 8))
              throw new Error(name + ': black picture');
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            const renderer = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
            return {
              name,
              renderer,
              width,
              height,
              png: canvas.toDataURL('image/png').split(',')[1],
            };
          } finally {
            scene.dispose();
            gl.getExtension('WEBGL_lose_context')?.loseContext();
          }
        };
      `,
      resolveDir: root,
    },
    bundle: true,
    write: false,
  });
  await page.addScriptTag({ content: outputFiles[0].text });
}

async function main() {
  // Requires macOS with AVIF encoding in sips so the assets need no additional encoder.
  if (process.platform !== 'darwin') throw new Error('Background stills require macOS sips');
  const { chromium } = loadPlaywright();
  const stage = mkdtempSync(join(tmpdir(), 'conduit-stills-'));
  try {
    const browser = await chromium.launch({
      headless: true,
      channel: process.env.CONDUIT_CHROMIUM_CHANNEL,
      args: swiftShaderArgs,
    });
    try {
      const page = await browser.newPage();
      await loadBackgroundRenderer(page);
      const [background] = process.argv.slice(2);
      const looks = await page.evaluate(
        (id) => window.looks.filter((look) => !id || look.background === id),
        background,
      );
      if (looks.length === 0) throw new Error(`Unknown background: ${background}`);
      const names = [];
      for (const options of looks) {
        const { name, png, width, height } = await page.evaluate(
          (look) => window.renderStill(look),
          options,
        );
        const source = join(stage, `${name}.png`);
        const filename = `${name}.avif`;
        const destination = join(stage, filename);
        writeFileSync(source, Buffer.from(png, 'base64'));
        execFileSync('sips', [
          '-s',
          'format',
          'avif',
          '-s',
          'formatOptions',
          '75',
          source,
          '--out',
          destination,
        ]);
        const { size } = statSync(destination);
        if (size >= limit) throw new Error(`${name}: ${size} bytes exceeds the limit (${limit})`);
        console.log(`${name}: ${width} × ${height}, ${size} bytes`);
        names.push(filename);
      }
      mkdirSync(output, { recursive: true });
      for (const name of names) renameSync(join(stage, name), join(output, name));
    } finally {
      await browser.close();
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
