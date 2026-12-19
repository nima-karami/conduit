import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadPlaywright } from '../../test/e2e/load-playwright.mjs';
import { auditTextFit } from '../../test/e2e/visual/text-fit.mjs';
import { catalogue } from './components.mjs';
import { auditControlFont } from './control-font.mjs';
import { auditInkClip } from './ink-clip.mjs';
import {
  indexedStoryIds,
  judgeVisit,
  motionSettings,
  storiesToVisit,
  unseenPrivateComponents,
  visitProblemDetail,
} from './render-judge.mjs';
import { renderPool, renderPoolSize } from './render-pool.mjs';

const site = fileURLToPath(new URL('../out/site', import.meta.url));
const repo = fileURLToPath(new URL('../../', import.meta.url));
const themes = ['aero-dark', 'aero', 'neon'];
const deadline = 20_000;
const mimeTypes = {
  css: 'text/css',
  html: 'text/html',
  js: 'text/javascript',
  json: 'application/json',
  mjs: 'text/javascript',
  png: 'image/png',
  svg: 'image/svg+xml',
  wasm: 'application/wasm',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

async function serve(req, res) {
  const path = resolve(
    site,
    `.${decodeURIComponent(new URL(req.url, 'http://localhost').pathname)}`,
  );
  if (!path.startsWith(site + sep)) {
    res.writeHead(404).end();
    return;
  }
  try {
    if (!(await stat(path)).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const body = await readFile(path);
    res.writeHead(200, {
      'Content-Type': mimeTypes[path.split('.').at(-1)] ?? 'application/octet-stream',
    });
    res.end(body);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      res.writeHead(404).end();
      return;
    }
    throw error;
  }
}

async function selectedStories() {
  const { values, positionals } = parseArgs({
    options: {
      all: { type: 'boolean' },
      base: { type: 'string' },
      only: { type: 'string', multiple: true },
    },
    allowPositionals: true,
  });
  const modes = [values.all, values.base, values.only].filter(Boolean);
  if (modes.length !== 1 || (positionals.length && !values.only)) {
    throw new Error('Usage: render.mjs --all | --base <commit> | --only <story files…>');
  }
  const { stories, preview } = JSON.parse(
    await readFile(resolve(site, 'story-modules.json'), 'utf8'),
  );
  const { entries } = JSON.parse(await readFile(resolve(site, 'index.json'), 'utf8'));
  let files;
  if (values.only) {
    files = [...values.only, ...positionals].map((file) => file.replace(/^\.\//, ''));
    for (const file of files) {
      if (!Object.hasOwn(stories, file)) throw new Error(`Unknown story file: ${file}`);
    }
  } else {
    const changed = values.base
      ? execFileSync('git', ['diff', '--name-only', '-z', values.base, '--'], {
          cwd: repo,
          encoding: 'utf8',
        }).split('\0')
      : [];
    files = storiesToVisit({ stories, preview, changed, all: values.all });
  }
  return {
    ids: indexedStoryIds(entries, Object.keys(stories), files, values.all),
    all: values.all === true,
  };
}

function createVisitor(page, origin, session, all) {
  let result;
  const requests = page.route('**/*', (route) => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.continue();
    result?.foreignRequests.push(url);
    return route.abort();
  });
  const routes = page.routeWebSocket('**/*', (socket) => {
    result?.foreignRequests.push(socket.url());
    return socket.close();
  });
  page.on('console', (message) => {
    if (!result || message.type() !== 'error') return;
    const error = message.text();
    const fault = /^\[story host\] unhandled (message|bridge): (.+)$/.exec(error);
    if (fault) result.faults.push({ kind: fault[1], name: fault[2] });
    else result.consoleErrors.push(error);
  });
  page.on('pageerror', (error) => result?.pageErrors.push(error.message));

  return async function visit(id, theme) {
    const started = performance.now();
    const visitResult = {
      id,
      theme,
      ready: false,
      storyError: null,
      consoleErrors: [],
      pageErrors: [],
      foreignRequests: [],
      faults: [],
      expectedErrors: [],
    };
    result = visitResult;
    let timer;
    let onCrash;
    const render = async () => {
      await Promise.all([requests, routes]);
      await page.context().clearCookies();
      const clearOrigin = async () => {
        await page.goto('about:blank', { timeout: deadline });
        await session.send('Storage.clearDataForOrigin', {
          origin,
          storageTypes: 'indexeddb,cache_storage',
        });
      };
      const load = async (motion) => {
        const settings = motionSettings(motion);
        await page.emulateMedia({ reducedMotion: settings.media });
        const params = new URLSearchParams({
          id,
          viewMode: 'story',
          globals: `theme:${theme};reduceMotion:${settings.global}`,
        });
        await page.goto(`${origin}/iframe.html?${params}`, { waitUntil: 'domcontentloaded' });
        const ready = await page.waitForFunction(
          ({ id, motion }) => {
            const { storyReady, storyError } = document.documentElement.dataset;
            const story = globalThis.__STORYBOOK_PREVIEW__?.storyRenders.find(
              (item) => item.id === id,
            )?.story;
            if (motion !== 'allowed' && story?.parameters.motion === 'allowed') return 'animate';
            return storyReady === 'true' || storyError !== undefined;
          },
          { id, motion },
        );
        try {
          return (await ready.jsonValue()) === 'animate';
        } finally {
          await ready.dispose();
        }
      };

      // The prepared story supplies the opt-in before its reduced-motion render can be judged.
      if (await load()) {
        await clearOrigin();
        await page.context().clearCookies();
        for (const evidence of [
          visitResult.consoleErrors,
          visitResult.pageErrors,
          visitResult.foreignRequests,
          visitResult.faults,
        ])
          evidence.length = 0;
        await load('allowed');
      }
      await delay(300);
      const state = await page.evaluate((id) => {
        const { storyReady, storyError } = document.documentElement.dataset;
        const render = globalThis.__STORYBOOK_PREVIEW__?.storyRenders.find(
          (item) => item.id === id,
        );
        return {
          ready: storyReady === 'true',
          storyError: storyError ?? null,
          expectedErrors: render?.story?.parameters.expectedErrors ?? [],
        };
      }, id);
      Object.assign(visitResult, state);
      if (all && visitResult.ready) {
        visitResult.renderedComponentIds = await page.evaluate(() =>
          globalThis.__conduitRenderedComponentIds(),
        );
      }
      const findings = visitResult.ready
        ? {
            textFit: await auditTextFit(page),
            inkClip: await auditInkClip(page),
            controlFont: await auditControlFont(page),
          }
        : { textFit: [], inkClip: [], controlFont: [] };
      await clearOrigin();
      return findings;
    };

    let findings;
    try {
      findings = await Promise.race([
        render(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('visit exceeded 20 seconds')), deadline);
          onCrash = () => reject(new Error('Page crashed'));
          page.once('crash', onCrash);
        }),
      ]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(visitProblemDetail(visitResult, reason), { cause: error });
    } finally {
      clearTimeout(timer);
      page.off('crash', onCrash);
      result = undefined;
    }
    return {
      problems: [
        ...judgeVisit(visitResult),
        ...findings.inkClip.map(
          ({ path, text, cut }) =>
            `${id} [${theme}] letters cut off by ${cut} px at ${path}: ${JSON.stringify(text)}`,
        ),
        ...findings.controlFont.map(
          ({ path, font }) =>
            `${id} [${theme}] control uses the browser's own font (${font}) at ${path}`,
        ),
      ],
      duration: performance.now() - started,
      label: `${id} [${theme}]`,
      renderedComponentIds: visitResult.renderedComponentIds ?? [],
      textFit: findings.textFit.map(
        ({ kind, path, text }) =>
          `${id} [${theme}] text fit (${kind}) at ${path}: ${JSON.stringify(text)}`,
      ),
    };
  };
}

async function main() {
  const { ids, all } = await selectedStories();
  if (!ids.length) {
    console.log('No affected stories');
    return;
  }
  const server = createServer((req, res) => {
    serve(req, res).catch((error) => {
      console.error(error);
      res.writeHead(500).end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const { chromium } = loadPlaywright();
    const browser = await chromium.launch({ headless: true });
    try {
      const jobs = themes.flatMap((theme) => ids.map((id) => ({ id, theme })));
      const started = performance.now();
      const workers = renderPoolSize(jobs.length, availableParallelism());
      const results = await renderPool(
        jobs,
        workers,
        async () => {
          const page = await browser.newPage({
            viewport: { width: 1440, height: 900 },
            reducedMotion: 'reduce',
            serviceWorkers: 'block',
          });
          try {
            await page.addInitScript((origin) => {
              if (location.origin === origin) sessionStorage.clear();
            }, origin);
            const session = await page.context().newCDPSession(page);
            const visit = createVisitor(page, origin, session, all);
            return {
              visit: ({ id, theme }) => visit(id, theme),
              close: () => page.close(),
            };
          } catch (error) {
            await page.close();
            throw error;
          }
        },
        ({ id, theme }, error, duration) => ({
          label: `${id} [${theme}]`,
          problems: [
            `${id} [${theme}] ${(error instanceof Error ? error.message : String(error)).replace(/\s*\r?\n\s*/g, ' ')}`,
          ],
          textFit: [],
          renderedComponentIds: [],
          duration,
        }),
      );
      for (const result of results) {
        for (const warning of result.textFit) console.warn(warning);
        for (const problem of result.problems) console.error(problem);
      }
      console.log(
        `Visited ${jobs.length} story/theme combinations in ${((performance.now() - started) / 1000).toFixed(1)} s using ${workers} pages`,
      );
      console.log('Slowest visits');
      for (const { label, duration } of [...results]
        .sort((a, b) => b.duration - a.duration)
        .slice(0, 10)) {
        console.log(`  ${(duration / 1000).toFixed(2)} s  ${label}`);
      }
      const unseen = all
        ? unseenPrivateComponents(
            catalogue(repo),
            results.map(({ renderedComponentIds }) => renderedComponentIds),
          )
        : [];
      for (const id of unseen) console.error(`Private component never rendered: ${id}`);
      if (unseen.length || results.some(({ problems }) => problems.length)) process.exitCode = 1;
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
