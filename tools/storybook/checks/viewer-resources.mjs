import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const stories = [
  { id: 'components-review-diffviewer--inline', ready: '.viewer__monaco .view-lines' },
  { id: 'components-review-imagediff--side-by-side', ready: '.imgdiff img' },
  { id: 'components-review-imageviewer--loaded', ready: '.imgstage__img--ready' },
  { id: 'components-editor-codeviewer--editable', ready: '.viewer__monaco .view-lines' },
  { id: 'components-editor-htmlviewer--rendered', ready: 'webview iframe' },
  { id: 'components-editor-webview--loaded', ready: 'webview iframe' },
  { id: 'surfaces-pdf-viewer--report', ready: '.pdfview canvas', workers: 1 },
  { id: 'surfaces-plan-editor--code-fence', ready: '.plan__code .view-lines' },
  { id: 'surfaces-mermaid-diagram--flowchart', ready: '.mermaid-diagram__svg svg' },
];

export async function checkViewerResources(browser, origin) {
  for (const story of stories) {
    const page = await browser.newPage();
    try {
      await checkStory(page, origin, story);
    } finally {
      await page.close();
    }
  }
}

async function checkStory(page, origin, { id, ready, workers }) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.addInitScript(() => {
    const contexts = new Set();
    for (const prototype of [HTMLCanvasElement.prototype, window.OffscreenCanvas?.prototype]) {
      if (!prototype) continue;
      const original = prototype.getContext;
      prototype.getContext = function (kind, ...args) {
        const context = original.call(this, kind, ...args);
        if (context && ['webgl', 'webgl2', 'experimental-webgl'].includes(kind)) {
          if (![...contexts].some((reference) => reference.deref() === context)) {
            contexts.add(new WeakRef(context));
          }
        }
        return context;
      };
    }
    window.storyResourceProbe = {
      documentId: performance.timeOrigin,
      countWebgl: () =>
        [...contexts].filter((reference) => {
          const context = reference.deref();
          return context && !context.isContextLost();
        }).length,
    };
  });
  const cdp = await page.context().newCDPSession(page);
  await page.goto(new URL(`/iframe.html?id=${id}&viewMode=story&viewerLifecycle`, origin).href);
  await page
    .locator('html[data-story-ready="true"]')
    .waitFor({ state: 'attached', timeout: 20_000 });
  const documentId = await page.evaluate(() => window.storyResourceProbe.documentId);
  const mounted = page.locator('[data-viewer-mounted]');
  const toggle = () =>
    page.evaluate(() => window.dispatchEvent(new Event('storybook:toggle-viewer')));

  async function sample() {
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await cdp.send('HeapProfiler.collectGarbage');
    const probe = await page.evaluate(() => ({
      documentId: window.storyResourceProbe.documentId,
      webgl: window.storyResourceProbe.countWebgl(),
    }));
    assert.equal(probe.documentId, documentId, `${id} navigated instead of remounting`);
    assert.deepEqual(errors, [], `${id} emitted browser errors`);
    return { workers: page.workers().length, webgl: probe.webgl };
  }

  const baseline = new Map();
  for (let visit = 1; visit <= 10; visit++) {
    await mounted.locator(ready).first().waitFor({ timeout: 10_000 });
    for (const phase of ['mounted', 'unmounted']) {
      if (phase === 'unmounted') {
        await toggle();
        await mounted.waitFor({ state: 'detached' });
      }
      const counts = await sample();
      console.log(id, visit, phase, counts);
      if (visit === 1) {
        if (phase === 'mounted' && workers !== undefined) assert.equal(counts.workers, workers);
        baseline.set(phase, counts);
      } else {
        const first = baseline.get(phase);
        for (const resource of ['workers', 'webgl']) {
          assert.ok(
            counts[resource] <= first[resource],
            `${id} visit ${visit} ${phase}: ${resource} grew from ${first[resource]} to ${counts[resource]}`,
          );
        }
      }
    }
    if (visit < 10) await toggle();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [origin, playwrightModule, executablePath] = process.argv.slice(2);
  if (!origin || !playwrightModule) {
    throw new Error(
      'Usage: node tools/storybook/checks/viewer-resources.mjs <static-site-url> <playwright-module> [chromium-executable]',
    );
  }
  const { chromium } = await import(playwrightModule);
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    await checkViewerResources(browser, origin);
  } finally {
    await browser.close();
  }
}
