import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadPlaywright } from '../../test/e2e/load-playwright.mjs';
import { auditTextFit } from '../../test/e2e/visual/text-fit.mjs';
import { judgeVisit, storiesToVisit } from './render-judge.mjs';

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
  const paths = new Set(files);
  return Object.values(entries)
    .filter(
      (entry) =>
        entry.type === 'story' && paths.has(`storybook/${entry.importPath.replace(/^\.\//, '')}`),
    )
    .map((entry) => entry.id)
    .sort();
}

async function visit(browser, origin, id, theme) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const result = {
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
  let timer;
  const render = async () => {
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (new URL(url).origin === origin) return route.continue();
      result.foreignRequests.push(url);
      return route.abort();
    });
    await page.routeWebSocket('**/*', (socket) => {
      result.foreignRequests.push(socket.url());
      return socket.close();
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const error = message.text();
      const fault = /^\[story host\] unhandled (message|bridge): (.+)$/.exec(error);
      if (fault) result.faults.push({ kind: fault[1], name: fault[2] });
      else result.consoleErrors.push(error);
    });
    page.on('pageerror', (error) => result.pageErrors.push(error.message));
    const params = new URLSearchParams({
      id,
      viewMode: 'story',
      globals: `theme:${theme};reduceMotion:on`,
    });
    await page.goto(`${origin}/iframe.html?${params}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const { storyReady, storyError } = document.documentElement.dataset;
      return storyReady === 'true' || storyError !== undefined;
    });
    const state = await page.evaluate((id) => {
      const { storyReady, storyError } = document.documentElement.dataset;
      const render = globalThis.__STORYBOOK_PREVIEW__?.storyRenders.find((item) => item.id === id);
      return {
        ready: storyReady === 'true',
        storyError: storyError ?? null,
        expectedErrors: render?.story?.parameters.expectedErrors ?? [],
      };
    }, id);
    Object.assign(result, state);
    return result.ready ? auditTextFit(page) : [];
  };

  let findings = [];
  try {
    findings = await Promise.race([
      render(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('visit exceeded 20 seconds')), deadline);
      }),
    ]);
  } catch (error) {
    result.storyError = error.message;
  } finally {
    clearTimeout(timer);
    await page.close();
  }
  return {
    problems: judgeVisit(result),
    textFit: findings.map(
      ({ kind, path, text }) =>
        `${id} [${theme}] text fit (${kind}) at ${path}: ${JSON.stringify(text)}`,
    ),
  };
}

async function main() {
  const ids = await selectedStories();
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
      const jobs = ids.flatMap((id) => themes.map((theme) => ({ id, theme })));
      const problems = [];
      for (let offset = 0; offset < jobs.length; offset += 4) {
        const batch = await Promise.all(
          jobs.slice(offset, offset + 4).map(({ id, theme }) => visit(browser, origin, id, theme)),
        );
        for (const result of batch) {
          problems.push(...result.problems);
          for (const warning of result.textFit) console.warn(warning);
        }
      }
      for (const problem of problems) console.error(problem);
      console.log(`Visited ${jobs.length} story/theme combinations`);
      if (problems.length) process.exitCode = 1;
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
