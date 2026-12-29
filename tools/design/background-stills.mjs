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
    absWorkingDir: root,
    entryPoints: ['tools/storybook/checks/scene-check.ts'],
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
