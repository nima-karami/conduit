import { writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { dirname, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadPlaywright } from '../../../test/e2e/load-playwright.mjs';
import { auditTextFit } from '../../../test/e2e/visual/text-fit.mjs';
import { localWorkerBudget } from '../../verification/test-budget.mjs';
import { auditA11y } from './a11y.mjs';
import { auditAppearancePicker } from './appearance-picker.mjs';
import { auditControlFont } from './control-font.mjs';
import { auditInkClip } from './ink-clip.mjs';
import { judgeVisit, storyMedia, visitProblemDetail } from './render-judge.mjs';
import { mergeProblems, planRender, renderJobs, renderOptions, shardJobs } from './render-plan.mjs';
import { renderPool, renderPoolSize } from './render-pool.mjs';
import { checkSceneShaders } from './scene-shaders.mjs';

const site = fileURLToPath(new URL('../out/site', import.meta.url));
const deadline = 20_000;
const mimeTypes = {
  avif: 'image/avif',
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

async function requestedRender() {
  const { values, positionals } = parseArgs({
    options: {
      ...renderOptions,
      plan: { type: 'string' },
      shard: { type: 'string' },
      report: { type: 'string' },
    },
    allowPositionals: true,
  });
  if (
    values.plan !== undefined &&
    (values.all || values.base !== undefined || values.only || positionals.length)
  ) {
    throw new Error('--plan cannot be combined with --all, --base, --only or story files');
  }
  const plan = values.plan
    ? JSON.parse(await readFile(values.plan, 'utf8'))
    : await planRender(values, positionals);
  const jobs = renderJobs(plan.ids, plan.base);
  if (values.shard && !values.report) throw new Error('--shard needs --report <file>');
  return {
    plan,
    jobs: values.shard ? shardJobs(jobs, values.shard) : jobs,
    report: values.report,
  };
}

function createVisitor(page, origin, session, all, axe) {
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
      // A story's parameters can ask for other media (storyMedia) and for a real pointer resting
      // on one element (`hover: '<selector>'`), which synthetic events never give `:hover`. The
      // parameters are known only once the story is prepared, so a story that asks for other
      // media is loaded again under them; its checks wait for the hover they asked for.
      const load = async (asked = {}) => {
        const settings = storyMedia(asked);
        await page.emulateMedia(settings.media);
        const params = new URLSearchParams({
          id,
          viewMode: 'story',
          // The addon would run axe itself on every visit, and two runs can't overlap.
          globals: `theme:${theme};reduceMotion:${settings.global};a11y.manual:!true`,
        });
        await page.goto(`${origin}/iframe.html?${params}`, { waitUntil: 'domcontentloaded' });
        let hovered = false;
        for (;;) {
          const step = await page.waitForFunction(
            ({ id, media, hovered }) => {
              const { storyReady, storyError } = document.documentElement.dataset;
              const story = globalThis.__STORYBOOK_PREVIEW__?.storyRenders.find(
                (item) => item.id === id,
              )?.story;
              if (story) {
                const { forcedColors, hover } = story.parameters;
                if ((forcedColors === 'active') !== (media.forcedColors === 'active'))
                  return { reload: { forcedColors } };
                if (hover && !hovered && document.querySelector(hover)) return { hover };
              }
              return storyReady === 'true' || storyError !== undefined ? { done: true } : false;
            },
            { id, media: asked, hovered },
          );
          const next = await step.jsonValue();
          await step.dispose();
          if (next.hover) {
            await page.hover(next.hover, { timeout: deadline });
            hovered = true;
          } else return next.reload ?? null;
        }
      };

      const wanted = await load();
      if (wanted) {
        await clearOrigin();
        await page.context().clearCookies();
        for (const evidence of [
          visitResult.consoleErrors,
          visitResult.pageErrors,
          visitResult.foreignRequests,
          visitResult.faults,
        ])
          evidence.length = 0;
        if (await load(wanted)) throw new Error(`${id} asked for other media twice`);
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
          pans: render?.story?.parameters.pans,
        };
      }, id);
      const { pans, ...outcome } = state;
      Object.assign(visitResult, outcome);
      if (all && visitResult.ready) {
        visitResult.renderedComponentIds = await page.evaluate(() =>
          globalThis.__conduitRenderedComponentIds(),
        );
      }
      const findings = visitResult.ready
        ? {
            textFit: await auditTextFit(page, { pans }),
            inkClip: await auditInkClip(page),
            controlFont: await auditControlFont(page),
            a11y: await auditA11y(page, axe),
            appearance:
              id === 'screens-settings-appearance--populated'
                ? await auditAppearancePicker(page)
                : [],
          }
        : { textFit: [], inkClip: [], controlFont: [], a11y: [], appearance: [] };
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
        ...findings.appearance.map((problem) => `${id} [${theme}] ${problem}`),
        ...findings.inkClip.map(
          ({ path, text, cut }) =>
            `${id} [${theme}] letters cut off by ${cut} px at ${path}: ${JSON.stringify(text)}`,
        ),
        ...findings.controlFont.map(
          ({ path, font }) =>
            `${id} [${theme}] control uses the browser's own font (${font}) at ${path}`,
        ),
        ...findings.a11y.map(
          ({ rule, target, expected }) =>
            `${id} [${theme}] a11y ${rule} at ${target}: ${expected.replace(/\s*\r?\n\s*/g, ' ')}`,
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
  const { plan, jobs, report } = await requestedRender();
  const all = plan.base === 'all';
  if (!jobs.length) {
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
    // The scene stories also cover fallback on hosts where software drawing is intentionally off.
    const sceneJob = jobs.find(({ checkSceneShaders }) => checkSceneShaders);
    let sceneShadersChecked = false;
    let shaderProblem;
    if (sceneJob) {
      console.log(`Checking scene shaders with ${sceneJob.id} [${sceneJob.theme}]`);
      const diagnostics = resolve(
        report ? dirname(report) : resolve(site, '..'),
        'scene-diagnostics',
      );
      try {
        await checkSceneShaders(chromium, diagnostics);
        sceneShadersChecked = true;
      } catch (error) {
        shaderProblem = error instanceof Error ? error.message : String(error);
        console.error(shaderProblem);
      }
    }
    const axe = await readFile(resolve(site, 'axe.min.js'), 'utf8');
    const browser = await chromium.launch({
      headless: true,
      channel: process.env.CONDUIT_CHROMIUM_CHANNEL,
    });
    try {
      const started = performance.now();
      const workers = renderPoolSize(
        jobs.length,
        process.env.CI ? availableParallelism() : localWorkerBudget(),
      );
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
            const visit = createVisitor(page, origin, session, all, axe);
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
      const visits = {
        sceneShadersChecked,
        visited: results.map(({ label }) => label),
        renderedComponentIds: [
          ...new Set(results.flatMap(({ renderedComponentIds }) => renderedComponentIds)),
        ],
      };
      // A shard sees only its share, so CI judges the whole from the reports.
      if (report) writeFileSync(report, JSON.stringify(visits));
      const incomplete = report ? [] : mergeProblems(plan, [visits]);
      for (const problem of incomplete) console.error(problem);
      if (shaderProblem || incomplete.length || results.some(({ problems }) => problems.length))
        process.exitCode = 1;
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
