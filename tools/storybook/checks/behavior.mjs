import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { loadPlaywright } from '../../../test/e2e/load-playwright.mjs';
import { readStyles } from '../../../test/helpers/styles.ts';
import { availablePort } from '../run.mjs';
import { auditA11y } from './a11y.mjs';
import { agentChecks } from './dashboard-agents.mjs';
import { machineChecks } from './dashboard-machines.mjs';
import { liveMarkChecks } from './live-mark-film.mjs';
import { themes } from './render-plan.mjs';
import { signedInChecks } from './signed-in-app.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const off = 'primitives-toggle--off';
const on = 'primitives-toggle--on';
const action = 'storybook/actions/action-event';
const mime = {
  '.avif': 'image/avif',
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function serve(directory) {
  const root = resolve(repo, directory);
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      const file = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!file.startsWith(root + sep)) {
        response.writeHead(404).end();
        return;
      }
      const body = await readFile(file);
      response.writeHead(200, {
        'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
      });
      response.end(body);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') response.writeHead(404).end();
      else {
        console.error(error);
        response.writeHead(500).end();
      }
    }
  });
  return { origin: `http://127.0.0.1:${await listen(server)}`, close: () => close(server) };
}

function managerUrl(origin, storyId, theme = 'liquid-night') {
  return `${origin}/?${new URLSearchParams({ path: `/story/${storyId}`, globals: `theme:${theme};reduceMotion:on` })}`;
}

function previewFrame(page) {
  return page.frameLocator('#storybook-preview-iframe');
}

async function ready(frame) {
  await frame.locator('html[data-story-ready="true"]').waitFor({ state: 'attached' });
}

async function visitManager(page, origin, storyId, theme) {
  await page.goto(managerUrl(origin, storyId, theme), { waitUntil: 'domcontentloaded' });
  const frame = previewFrame(page);
  await ready(frame);
  return frame;
}

async function storyIsolation(page, origin) {
  const frame = await visitManager(page, origin, off);
  await frame.locator('html').evaluate(() => {
    localStorage.setItem('conduit-behavior', 'planted');
    window.__conduitBehavior = 'planted';
  });
  await page.locator(`[data-item-id="${on}"]`).click();
  await frame.getByRole('switch', { checked: true }).waitFor();
  await ready(frame);
  assert.deepEqual(
    await frame
      .locator('html')
      .evaluate(() => [localStorage.getItem('conduit-behavior'), window.__conduitBehavior ?? null]),
    [null, null],
  );
}

async function controlsTab(page) {
  await page.getByRole('tab', { name: /^Controls/ }).click();
  return page.getByRole('tabpanel').filter({ visible: true });
}

async function toggleControls(page, origin) {
  const frame = await visitManager(page, origin, off);
  const panel = await controlsTab(page);
  const field = panel.locator('input[name="value"]');
  await frame.getByRole('switch', { checked: false }).click();
  await frame.getByRole('switch', { checked: true }).waitFor();
  await panel.locator('input[name="value"]:checked').waitFor({ state: 'attached' });
  assert.equal(await field.isChecked(), true);
}

function children(page) {
  const frame = previewFrame(page);
  return themes.map((theme) => frame.frameLocator(`[data-side-by-side-frame="${theme}"]`));
}

async function controlsPropagate(page, origin) {
  let starting;
  const primary = page.route(
    (url) =>
      url.pathname.endsWith('/iframe.html') &&
      url.searchParams.get('globals')?.includes('theme:liquid-night'),
    async (route) => {
      starting = await previewFrame(page).locator('[data-side-by-side-frame]').count();
      await route.continue();
    },
    { times: 1 },
  );
  await primary;
  await visitManager(page, origin, off, 'all');
  assert.equal(starting, 1, 'The primary frame must start before its siblings');
  const frames = children(page);
  await Promise.all(frames.map(ready));
  const panel = await controlsTab(page);
  await panel.locator('label:has(input[name="value"])').click();
  await Promise.all(frames.map((frame) => frame.getByRole('switch', { checked: true }).waitFor()));
  for (const [index, frame] of frames.entries()) {
    assert.equal(await frame.locator('html').getAttribute('data-theme'), themes[index]);
  }
}

async function watchActions(page) {
  await page.addInitScript((eventName) => {
    if (window.top !== window) return;
    window.__conduitBehaviorActions = [];
    window.addEventListener('message', (message) => {
      if (
        message.source !== document.querySelector('#storybook-preview-iframe')?.contentWindow ||
        message.origin !== location.origin ||
        typeof message.data !== 'string' ||
        !message.data.includes(eventName)
      )
        return;
      const { event } = JSON.parse(message.data);
      if (event?.type === eventName) window.__conduitBehaviorActions.push(event.args);
    });
  }, action);
}

async function primaryActions(page, origin) {
  await watchActions(page);
  await visitManager(page, origin, off, 'all');
  const frames = children(page);
  await Promise.all(frames.map(ready));
  for (const frame of frames.slice(1)) {
    await frame.getByRole('switch', { checked: false }).click();
    await frame.getByRole('switch', { checked: true }).waitFor();
    const secondaryAction = await frame
      .locator('html')
      .evaluate((_, event) => Boolean(window.__STORYBOOK_ADDONS_CHANNEL__.last(event)), action);
    assert.equal(secondaryAction, true, 'The secondary switch must produce an action locally');
  }
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.deepEqual(await page.evaluate(() => window.__conduitBehaviorActions), []);
  await frames[0].getByRole('switch').click();
  const primaryAction = await frames[0]
    .locator('html')
    .evaluate((_, event) => window.__STORYBOOK_ADDONS_CHANNEL__.last(event), action);
  assert.ok(primaryAction, 'The primary switch must produce an action locally');
  await page.waitForFunction(() => window.__conduitBehaviorActions.length > 0);
  assert.deepEqual(await page.evaluate(() => window.__conduitBehaviorActions), [primaryAction]);
}

async function rejectForeignAction(page, origin, foreignOrigin) {
  await watchActions(page);
  await page.route(`${foreignOrigin}/conduit-origin-probe`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script>
        parent.postMessage(JSON.stringify({
          key: 'storybook-channel',
          event: { type: '${action}', from: 'foreign-probe', args: [{ id: 'foreign-probe', count: 0, data: { name: 'foreign-probe', args: [] }, options: { limit: 50 } }] }
        }), ${JSON.stringify(origin)});
        parent.postMessage({ conduitOriginProbe: true }, ${JSON.stringify(origin)});
      </script>`,
    }),
  );
  const shell = await visitManager(page, origin, off, 'all');
  await ready(children(page)[0]);
  await shell
    .locator('[data-side-by-side-frame="liquid-night"]')
    .evaluate((frame, foreignOrigin) => {
      const source = frame.contentWindow;
      window.addEventListener('message', (message) => {
        if (
          message.source === source &&
          message.origin === foreignOrigin &&
          message.data?.conduitOriginProbe === true
        ) {
          document.documentElement.dataset.foreignOriginProbe = 'true';
        }
      });
      frame.src = `${foreignOrigin}/conduit-origin-probe`;
    }, foreignOrigin);
  await shell.locator('html[data-foreign-origin-probe="true"]').waitFor({ state: 'attached' });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  assert.deepEqual(await page.evaluate(() => window.__conduitBehaviorActions), []);
}

async function primaryPanels(page, origin) {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    window.__conduitBehaviorReports = [];
    window.addEventListener('message', (message) => {
      if (
        message.source !== document.querySelector('#storybook-preview-iframe')?.contentWindow ||
        message.origin !== location.origin ||
        typeof message.data !== 'string' ||
        !message.data.includes('storyFinished')
      )
        return;
      const { event } = JSON.parse(message.data);
      if (event?.type !== 'storyFinished') return;
      for (const report of event.args[0]?.reporters ?? []) {
        if (report.type === 'a11y' && report.result?.url) {
          window.__conduitBehaviorReports.push(report.result.url);
        }
      }
    });
  });
  await visitManager(page, origin, off, 'all');
  const frames = children(page);
  await Promise.all(frames.map(ready));
  await page.getByRole('tab', { name: 'Composition' }).click();
  await page.getByRole('button', { name: /^Toggle \(/ }).click();
  await frames[0].locator('[data-composition-outline] > div').first().waitFor();
  for (const frame of frames.slice(1))
    assert.equal(await frame.locator('[data-composition-outline]').count(), 0);
  await page.waitForFunction(() => window.__conduitBehaviorReports.length > 0);
  const reports = await page.evaluate(() => window.__conduitBehaviorReports);
  for (const result of reports) {
    assert.match(
      new URL(result).searchParams.get('globals') ?? '',
      /(?:^|;)theme:liquid-night(?:;|$)/,
    );
  }
}

async function frameRecovery(page, origin) {
  await page.route(
    (url) =>
      url.pathname.endsWith('/iframe.html') &&
      url.searchParams.get('globals')?.includes('theme:liquid-night'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<html data-story-error="Planted frame failure"><body></body></html>',
      }),
    { times: 1 },
  );
  const frame = await visitManager(page, origin, off, 'all');
  const primary = frame.getByRole('region', { name: /Primary/ });
  await primary.getByText('Planted frame failure', { exact: true }).waitFor();
  assert.equal(await frame.locator('[data-side-by-side-frame]').count(), 1);
  await primary.getByRole('button', { name: 'Reload' }).click();
  await Promise.all(children(page).map(ready));
}

async function comparisonPlaysScreen(page, origin) {
  const frame = await visitManager(page, origin, 'screens-main-window--populated', 'all');
  assert.equal(await frame.locator('html').getAttribute('data-story-error'), null);
  for (const child of children(page)) {
    await ready(child);
    await child.locator('body[data-story-terminal-ready="true"]').waitFor({ state: 'attached' });
    await child.locator('.xterm-screen').filter({ visible: true }).first().waitFor();
    assert.deepEqual(
      await child.locator('html').evaluate(() => [innerWidth, innerHeight]),
      [1440, 900],
    );
  }
}

export async function accessibilityCheck(page) {
  const axe = await readFile(resolve(repo, 'tools/storybook/out/site/axe.min.js'), 'utf8');
  const audit = async (body) => {
    await page.setContent(`<body style="background:#fff;color:#000">${body}</body>`);
    return auditA11y(page, axe);
  };
  const found = await audit(`
    <button id="unnamed" style="width:32px;height:32px"></button>
    <p id="faint" style="color:#bbb">Too faint to read</p>
    <div id="small"><button style="width:12px;height:12px;padding:0">a</button><button
      style="width:12px;height:12px;padding:0">b</button></div>
    <div role="button" tabindex="0" id="outer" style="width:80px;height:40px"><button>in</button></div>
  `);
  const rules = new Set(found.map(({ rule }) => rule));
  for (const rule of ['button-name', 'color-contrast', 'target-size', 'nested-interactive'])
    assert.ok(rules.has(rule), `${rule} was not reported: ${JSON.stringify(found)}`);
  const contrast = found.find(({ rule }) => rule === 'color-contrast');
  assert.equal(contrast.target, '#faint');
  assert.match(contrast.expected, /4\.5:1/);
  // The signed-off code colours are exempt on Monaco's syntax and line numbers, nowhere else.
  const code = await audit(`<div class="monaco-editor"><div class="line-numbers"
    style="color:#bbb">1</div><div class="view-line"><span style="color:#bbb">let</span></div>
    <span id="widget" style="color:#bbb">Widget text</span></div>`);
  assert.deepEqual(
    code.map(({ target }) => target),
    ['#widget'],
  );
  // No landmark, heading, title or language: those are the page's, and a story has no page.
  assert.deepEqual(await audit('<button style="width:32px;height:32px">Named</button>'), []);
}

async function portAllocation() {
  const first = createServer();
  const second = createServer();
  try {
    const firstPort = await listen(first, await availablePort());
    const secondPort = await availablePort();
    assert.notEqual(secondPort, firstPort);
    assert.equal(await listen(second, secondPort), secondPort);
  } finally {
    if (second.listening) await close(second);
    if (first.listening) await close(first);
  }
}

function startDevServer() {
  return spawn('npm', ['run', 'storybook'], {
    cwd: repo,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
}

export async function liveDevServers(startProcess = startDevServer) {
  const processes = [];
  let stopping;

  function start() {
    const proc = startProcess();
    processes.push(proc);
    return new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(
        () => reject(new Error(`Storybook did not start:\n${output}`)),
        120_000,
      );
      const ready = (chunk) => {
        output += chunk.toString();
        const port = output.match(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)/)?.[1];
        if (port) {
          clearTimeout(timer);
          resolve(Number(port));
        }
      };
      proc.stdout.on('data', ready);
      proc.stderr.on('data', ready);
      proc.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Storybook exited ${code}:\n${output}`));
      });
    });
  }

  const stop = () => {
    stopping ??= Promise.all(
      processes.map(async (proc) => {
        if (proc.pid === undefined) return;
        const running = proc.exitCode === null && proc.signalCode === null;
        const exited = running ? once(proc, 'exit') : undefined;
        try {
          if (process.platform !== 'win32') process.kill(-proc.pid, 'SIGTERM');
          else if (running) proc.kill('SIGTERM');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
        await exited;
      }),
    );
    return stopping;
  };
  function interrupt(code) {
    void stop()
      .catch((error) => console.error(error))
      .finally(() => process.exit(code));
  }
  const onInterrupt = () => interrupt(130);
  const onTerminate = () => interrupt(143);
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  try {
    const first = await start();
    if (!stopping) assert.notEqual(await start(), first);
  } finally {
    try {
      await stop();
    } finally {
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
    }
  }
}

// esbuild and Vite wrap CSS differently even with minification disabled.
function cssTokens(value) {
  return value
    .split(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)
    .map((token, index) =>
      index % 2
        ? token
        : token
            .replace(/[\t\n\r\f ]+/g, ' ')
            .replace(/ *, */g, ',')
            .replace(/\( +/g, '(')
            .replace(/ +\)/g, ')'),
    )
    .join('');
}

async function tokenParity(browser, storybookOrigin, appOrigin) {
  const { outputFiles } = await build({
    entryPoints: [resolve(repo, 'tools/storybook/lib/globals.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
  });
  const { GLOBAL_CHOICES, settingsFor } = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
  );
  const {
    outputFiles: [hostFile],
  } = await build({
    stdin: {
      sourcefile: 'behavior-app-host.ts',
      resolveDir: repo,
      contents: `
        import { installStoryHost, setStoryHost } from './tools/storybook/host/story-host';
        import { connected, stateMessage } from './tools/storybook/fixtures/base';
        installStoryHost(JSON.parse(new URLSearchParams(location.search).get('settings')));
        setStoryHost({ on: { ready(_, emit) {
          emit(stateMessage({ agents: [], sessions: [], projects: [], repos: [] }));
          emit(connected());
        } } });
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  });
  const css = readStyles(resolve(repo, 'packages/client/styles.css'));
  const properties = [...new Set(css.match(/(?<![\w-])--[\w-]+/g))].sort();
  assert.ok(properties.length > 0, 'No CSS custom properties found');
  const jobs = themes.flatMap((theme) =>
    GLOBAL_CHOICES.density.flatMap((density) =>
      GLOBAL_CHOICES.fontSize.map((fontSize) => ({
        theme,
        density,
        fontSize,
        reduceMotion: 'on',
      })),
    ),
  );

  let cursor = 0;
  const errors = [];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
      });
      try {
        await page.addInitScript({
          content: `if (location.origin === ${JSON.stringify(appOrigin)}) { ${hostFile.text} }`,
        });
        const snapshot = () =>
          page.evaluate(async (properties) => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            const html = document.documentElement;
            // The app's report on this computer's graphics, which turns blur off. Not a setting.
            delete html.dataset.softwareRendering;
            // How the app's own start screen begins: Storybook has none.
            delete html.dataset.start;
            const data = { ...html.dataset };
            delete data.storyReady;
            delete data.storyError;
            const computed = getComputedStyle(html);
            return {
              data,
              properties: Object.fromEntries(
                properties.map((name) => [name, computed.getPropertyValue(name).trim()]),
              ),
            };
          }, properties);
        for (let g = jobs[cursor++]; g && errors.length === 0; g = jobs[cursor++]) {
          try {
            const storyQuery = new URLSearchParams({
              id: off,
              viewMode: 'story',
              globals: Object.entries(g)
                .map(([key, value]) => `${key}:${value}`)
                .join(';'),
            });
            await page.goto(`${storybookOrigin}/iframe.html?${storyQuery}`, {
              waitUntil: 'domcontentloaded',
            });
            await ready(page);
            const story = await snapshot();
            const appQuery = new URLSearchParams({ settings: JSON.stringify(settingsFor(g)) });
            await page.goto(`${appOrigin}/index.html?${appQuery}`, {
              waitUntil: 'domcontentloaded',
            });
            await page.locator('#root > *').first().waitFor({ state: 'attached' });
            const app = await snapshot();
            assert.deepEqual(story.data, app.data, 'HTML data attributes differ');
            const changed = properties.filter(
              (p) => cssTokens(story.properties[p]) !== cssTokens(app.properties[p]),
            );
            if (changed.length)
              throw new Error(
                changed
                  .map(
                    (p) =>
                      `${p}: ${JSON.stringify(story.properties[p])} vs ${JSON.stringify(app.properties[p])}`,
                  )
                  .join(', '),
              );
          } catch (error) {
            errors.push(`${g.theme}/${g.density}/${g.fontSize}: ${error.message}`);
          }
        }
      } finally {
        await page.close();
      }
    }),
  );
  if (errors.length) throw new Error(`Token mismatch:\n${errors.slice(0, 10).join('\n')}`);
  console.log(
    `Compared ${jobs.length} settings combinations and ${properties.length} CSS custom properties per combination`,
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      'dev-servers': { type: 'boolean' },
      'parity-only': { type: 'boolean' },
      'behavior-only': { type: 'boolean' },
      'signed-in-only': { type: 'boolean' },
    },
  });
  const only = ['parity-only', 'behavior-only', 'signed-in-only'].filter((name) => values[name]);
  if (only.length > 1)
    throw new Error(`Choose one of ${only.map((name) => `--${name}`).join(', ')}`);
  const resources = [];
  try {
    const storybook = await serve('tools/storybook/out/site');
    resources.push(storybook.close);
    const app = await serve('out');
    resources.push(app.close);
    const browser = await loadPlaywright().chromium.launch({ headless: true });
    resources.push(() => browser.close());
    async function check(name, run) {
      try {
        await run();
        console.log(`PASS ${name}`);
      } catch (error) {
        console.error(`FAIL ${name}: ${error.message}`);
        process.exitCode = 1;
      }
    }
    if (!values['parity-only']) {
      const signedIn = [...signedInChecks, ...agentChecks, ...machineChecks];
      const checks = [
        ['story isolation', storyIsolation],
        ['the accessibility check reports known faults', accessibilityCheck],
        ['Toggle Controls follow a click', toggleControls],
        ['Controls reach every frame', controlsPropagate],
        ['Actions follow Primary', primaryActions],
        ['Primary ignores messages from another origin', rejectForeignAction],
        ['Accessibility and Composition follow Primary', primaryPanels],
        ['comparison frames recover after Reload', frameRecovery],
        ['only the child canvases play the screen story', comparisonPlaysScreen],
        ...liveMarkChecks,
        ...signedIn,
      ];
      for (const [name, run] of values['signed-in-only'] ? signedIn : checks) {
        await check(name, async () => {
          const page = await browser.newPage({
            viewport: { width: 1440, height: 900 },
            reducedMotion: 'reduce',
          });
          page.setDefaultTimeout(15_000);
          try {
            await run(page, storybook.origin, app.origin);
          } finally {
            await page.close();
          }
        });
      }
      if (!values['signed-in-only'])
        await check('second server chooses another port', portAllocation);
      if (values['dev-servers'])
        await check('two Storybook dev servers choose different ports', liveDevServers);
    }
    if (!values['behavior-only'] && !values['signed-in-only']) {
      await check('app and Storybook token parity', () =>
        tokenParity(browser, storybook.origin, app.origin),
      );
    }
  } finally {
    for (const dispose of resources.reverse()) await dispose();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
