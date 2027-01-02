import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { loadPlaywright } from '../load-playwright.mjs';
import { CONDUIT_NETWORK_SCENES } from './conduit-network-scenes.mjs';

const mime = new Map([
  ['.css', 'text/css'],
  ['.html', 'text/html'],
  ['.js', 'text/javascript'],
  ['.json', 'application/json'],
  ['.mjs', 'text/javascript'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.ttf', 'font/ttf'],
  ['.wasm', 'application/wasm'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

async function serveStorybook(root, request, response) {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const path = await realpath(resolve(root, `.${pathname}`));
    if (!path.startsWith(`${root}${sep}`) || !(await stat(path)).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const body = await readFile(path);
    response.writeHead(200, {
      'Content-Type': mime.get(extname(path)) ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(body);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code) || error instanceof URIError) {
      response.writeHead(404).end();
    } else {
      console.error('[shoot] Storybook static server', error);
      response.writeHead(500).end();
    }
  }
}

async function layoutStats(page) {
  return page.evaluate(() => {
    const { documentElement: html } = document;
    const root = document.querySelector('#storybook-root');
    const offenders = [];
    let horizontalOverflowElements = 0;
    for (const element of root.querySelectorAll('*')) {
      if (!element.clientWidth || element.scrollWidth <= element.clientWidth + 1) continue;
      if (!element.checkVisibility({ visibilityProperty: true })) continue;
      horizontalOverflowElements++;
      if (offenders.length >= 24) continue;
      offenders.push({
        tag: element.localName,
        name: element.getAttribute('aria-label') ?? undefined,
        classes: [...element.classList].slice(0, 3),
        overflowX: getComputedStyle(element).overflowX,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      });
    }
    return {
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      document: {
        clientWidth: html.clientWidth,
        clientHeight: html.clientHeight,
        scrollWidth: html.scrollWidth,
        scrollHeight: html.scrollHeight,
        horizontalOverflow: Math.max(0, html.scrollWidth - html.clientWidth),
      },
      horizontalOverflowElements,
      offenders,
      media: {
        forcedColors: matchMedia('(forced-colors: active)').matches,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        direction: getComputedStyle(root).direction,
        colorScheme: getComputedStyle(html).colorScheme,
      },
    };
  });
}

async function keyboardTrace(page) {
  const focus = [];
  await page.evaluate(() => document.activeElement?.blur());
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    const target = await page.evaluate(() => {
      const element = document.activeElement;
      if (!element || element === document.body) return null;
      return {
        tag: element.localName,
        role: element.getAttribute('role'),
        label: (element.getAttribute('aria-label') ?? element.textContent ?? '')
          .trim()
          .slice(0, 100),
        focusVisible: element.matches(':focus-visible'),
        outlineStyle: getComputedStyle(element).outlineStyle,
        insideStory: Boolean(element.closest('#storybook-root')),
      };
    });
    focus.push({ key, target });
  }
  return focus;
}

async function capture(
  browser,
  { origin, name, scene, theme, viewport, dest, secondary, styleTheme },
) {
  const dimensions = secondary
    ? { width: Math.ceil(viewport.width / 2), height: Math.ceil(viewport.height / 2) }
    : viewport;
  const page = await browser.newPage({
    viewport: dimensions,
    deviceScaleFactor: secondary ? 2 : 1,
    colorScheme: theme,
    forcedColors: secondary ? 'active' : 'none',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const faults = [];
  try {
    page.on('pageerror', (error) => faults.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') faults.push(message.text());
    });
    page.on('response', (response) => {
      if (response.status() >= 400) faults.push(`HTTP ${response.status()} ${response.url()}`);
    });
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      faults.push(`Unexpected request: ${url}`);
      return route.abort();
    });
    await page.routeWebSocket('**/*', (socket) => {
      faults.push(`Unexpected WebSocket: ${socket.url()}`);
      return socket.close();
    });
    if (secondary) {
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.dir = 'rtl';
        });
      });
    }
    const params = new URLSearchParams({
      id: scene.storyId,
      viewMode: 'story',
      globals: `theme:${styleTheme};animations:${scene.animations ?? 'off'}`,
    });
    const response = await page.goto(`${origin}/iframe.html?${params}`, {
      waitUntil: 'domcontentloaded',
    });
    assert(response?.ok(), 'Storybook iframe did not load');
    try {
      await page.waitForFunction(
        () => {
          const { storyReady, storyError } = document.documentElement.dataset;
          return storyReady === 'true' || storyError !== undefined;
        },
        undefined,
        { timeout: 20_000 },
      );
    } catch (error) {
      throw new Error(faults.join('\n') || 'Story never reached its ready marker', {
        cause: error,
      });
    }
    const state = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    assert.equal(state.storyError, undefined, state.storyError);
    assert.equal(state.storyReady, 'true');
    await page.locator('#storybook-root').waitFor({ state: 'visible' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    assert.deepEqual(faults, []);
    const stats = await layoutStats(page);
    if (secondary) {
      assert.equal(stats.media.forcedColors, true);
      assert.equal(stats.media.reducedMotion, true);
      assert.equal(stats.media.direction, 'rtl');
      assert.equal(stats.viewport.devicePixelRatio, 2);
    }
    const takePicture = () => page.screenshot({ animations: 'disabled', caret: 'hide' });
    const png = scene.captureFrame
      ? await scene.captureFrame(page, takePicture)
      : await takePicture();
    const focus = await keyboardTrace(page);
    assert.deepEqual(faults, []);
    await mkdir(dest, { recursive: true });
    await Promise.all([
      writeFile(join(dest, `${name}.png`), png),
      writeFile(
        join(dest, `${name}.json`),
        `${JSON.stringify(
          {
            scene: name,
            storyId: scene.storyId,
            theme,
            scale: secondary ? '200% reflow using half CSS viewport and DPR 2' : '100%',
            ...stats,
            keyboard: focus,
          },
          null,
          2,
        )}\n`,
      ),
    ]);
    console.log(`[shoot] ${theme}${secondary ? ' accessibility' : ''} ${name}`);
  } finally {
    await page.close();
  }
}

export async function captureConduitNetwork({
  storybook,
  output,
  wanted,
  theme,
  viewport,
  scenes = CONDUIT_NETWORK_SCENES,
  styleTheme = 'liquid-night',
  outputTheme,
  accessibility = true,
}) {
  const names = wanted.length ? wanted : Object.keys(scenes);
  const themes = ['all', ''].includes(theme) ? ['light', 'dark'] : [theme];
  for (const name of names)
    assert(Object.hasOwn(scenes, name), `Unknown Conduit Network scene: ${name}`);
  assert(
    themes.every((name) => name === 'light' || name === 'dark'),
    'Conduit Network themes are light, dark, and all',
  );
  const root = await realpath(storybook);
  const { entries } = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  for (const name of names) {
    const { storyId } = scenes[name];
    assert.equal(entries[storyId]?.type, 'story', `Storybook build is missing ${storyId}`);
  }
  const server = createServer((request, response) => void serveStorybook(root, request, response));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const { chromium } = loadPlaywright();
    const browser = await chromium.launch({ headless: true });
    const errors = [];
    try {
      for (const colorScheme of themes) {
        for (const name of names) {
          const scene = scenes[name];
          const variants = accessibility && colorScheme === themes[0] ? [false, true] : [false];
          for (const secondary of variants) {
            const dest = secondary
              ? join(output, outputTheme ?? colorScheme, 'accessibility')
              : join(output, outputTheme ?? colorScheme);
            try {
              await capture(browser, {
                origin,
                name,
                scene,
                theme: colorScheme,
                viewport: viewport ?? scene.viewport,
                dest,
                secondary,
                styleTheme,
              });
            } catch (error) {
              const label = `${colorScheme}${secondary ? ' accessibility' : ''} ${name}`;
              errors.push(new Error(`${label}: ${error.message}`, { cause: error }));
              console.error(`[shoot] ${label}`, error);
            }
          }
        }
      }
    } finally {
      await browser.close();
    }
    if (errors.length) throw new AggregateError(errors, 'Conduit Network capture failed');
  } finally {
    await new Promise((done, reject) => server.close((error) => (error ? reject(error) : done())));
  }
}
