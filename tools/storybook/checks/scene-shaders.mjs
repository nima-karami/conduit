import { readFile } from 'node:fs/promises';

const stills = new URL('../../../packages/client/themes/liquid-night/stills/', import.meta.url);
const sceneCheck = new URL('../out/site/scene-check.js', import.meta.url);

async function checkTransition(page) {
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!gl) throw new Error('No WebGL2 for the background transition');
    const [first, next, last] = [
      window.looks[0],
      window.looks.find((look) => look.background === 'star-trails'),
      window.looks.find((look) => look.background === 'dunes'),
    ];
    const scene = window.createBackgroundScene(gl, { options: first, still: false });
    const pixels = () => {
      const frame = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      const status = gl.getError();
      if (status !== gl.NO_ERROR) throw new Error(`Background transition WebGL error ${status}`);
      return frame;
    };
    const error = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0) / a.length;
    let finished;
    try {
      scene.resize(canvas.width, canvas.height);
      scene.draw(0);
      const old = pixels();
      scene.update({ options: next, still: false });
      scene.draw(100);
      if (error(old, pixels()) > 0.1)
        throw new Error('The first transition frame does not match the outgoing scene');
      scene.draw(100.2);
      const blended = pixels();
      if (scene.settled() || error(old, blended) < 1)
        throw new Error('The outgoing frame did not blend over the new scene');
      scene.update({ options: last, still: false });
      scene.draw(100.23);
      if (error(blended, pixels()) > 0.1)
        throw new Error('An interrupted transition does not match its last blended frame');
      scene.draw(100.95);
      finished = pixels();
      if (!scene.settled() || error(blended, finished) < 1)
        throw new Error('The outgoing frame did not disappear after the transition');
    } finally {
      scene.dispose();
    }
    const incoming = window.createBackgroundScene(gl, { options: last, still: false });
    try {
      incoming.resize(canvas.width, canvas.height);
      incoming.draw(100.95 - 100.23);
      if (error(finished, pixels()) > 0.1)
        throw new Error('The last transition frame does not match the incoming scene');
    } finally {
      incoming.dispose();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  });
}

export async function checkSceneShaders(chromium) {
  const started = performance.now();
  const source = await readFile(sceneCheck, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('Missing scene-check.js. Run npm run storybook:build.', { cause: error });
  });
  const browser = await chromium.launch({
    headless: true,
    channel: process.env.CONDUIT_CHROMIUM_CHANNEL,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: source });
    await checkTransition(page);
    const looks = await page.evaluate(() => window.looks);
    await page.evaluate(() => {
      const checked = new Set();
      for (const look of window.looks) {
        if (checked.has(look.background)) continue;
        window.checkBackgroundMotion(look);
        checked.add(look.background);
      }
    });
    for (const options of looks) {
      const { name, renderer, png, width, height } = await page.evaluate(
        (look) => window.renderStill(look),
        options,
      );
      if (!/SwiftShader/i.test(renderer)) throw new Error(`Expected SwiftShader, got ${renderer}`);
      const avif = (await readFile(new URL(`${name}.avif`, stills))).toString('base64');
      const { mean, fraction } = await page.evaluate(
        async ({ avif, png, width, height }) => {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const pixels = async (type, encoded) => {
            const image = new Image();
            image.src = `data:image/${type};base64,${encoded}`;
            await image.decode();
            if (image.width !== width || image.height !== height)
              throw new Error(
                `Expected ${width} × ${height}, got ${image.width} × ${image.height}`,
              );
            ctx.drawImage(image, 0, 0);
            return ctx.getImageData(0, 0, width, height).data;
          };
          const fresh = await pixels('png', png);
          const saved = await pixels('avif', avif);
          let sum = 0;
          let outliers = 0;
          for (let i = 0; i < fresh.length; i++) {
            if (i % 4 === 3) continue;
            const delta = Math.abs(fresh[i] - saved[i]);
            sum += delta;
            if (delta > 12) outliers++;
          }
          const channels = width * height * 3;
          return { mean: sum / channels, fraction: outliers / channels };
        },
        { avif, png, width, height },
      );
      // Lossy encoding can move a few edge pixels more than it moves the whole picture.
      const difference = `mean ${mean.toFixed(2)}, ${(100 * fraction).toFixed(2)}% outliers`;
      if (mean > 3 || fraction > 0.015)
        throw new Error(`${name} differs from its still frame (${difference})`);
      console.log(`${name} drew with SwiftShader and matches its AVIF (${difference})`);
    }
    console.log(
      `SwiftShader checked transitions, 10 moving frames and 18 stills in ${((performance.now() - started) / 1000).toFixed(2)}s`,
    );
  } finally {
    await browser.close();
  }
}
