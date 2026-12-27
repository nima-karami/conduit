/**
 * Output into hidden terminals is parsed, never drawn. A hidden pane has no box, so xterm's DOM
 * renderer cannot cache a glyph width there and forces one layout per cell it draws, and xterm
 * drew on every scroll although it was paused (terminal-paused-draw.ts).
 */
import {
  assert,
  evaluateMain,
  openSession,
  pollUntil,
  runScenario,
  tapBridge,
} from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

const HIDDEN = 10;
const TOTAL_BYTES = 2 * 1024 * 1024;
const CHUNK_BYTES = 8 * 1024;
const BUDGET_MS = 40_000;
// The bar terminal-gpu-reset uses for a screen with text on it.
const MIN_GLYPH_PX = 2000;

await runScenario('hidden-terminal-output', async ({ app, page, log }) => {
  await page.addInitScript(() => {
    window.__terms = {};
  });
  await page.evaluate(() => {
    window.__terms = {};
  });
  for (let i = 0; i <= HIDDEN; i++) await openSession(page, { path: project });
  // After a reload every pane but the shown one is opened hidden, on the DOM renderer.
  await page.reload();
  await page.waitForFunction(() => !!window.agentDeck);
  await tapBridge(page);
  await page.waitForFunction((n) => Object.keys(window.__terms).length >= n, HIDDEN + 1);
  // xterm learns that a pane is hidden from an observer, a frame or two after it opens.
  await page.waitForFunction((n) => {
    const paused = Object.values(window.__terms).filter(
      (term) => term._core._renderService._isPaused,
    );
    return paused.length >= n;
  }, HIDDEN);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const busy = async () =>
    (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;

  await page.evaluate(() => {
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    window.__measured = 0;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if (this.parentElement?.className === 'xterm-width-cache-measure-container') {
          window.__measured++;
        }
        return own.get.call(this);
      },
    });
  });

  const run = async (name, fullScreen) => {
    const before = await busy();
    const result = await page.evaluate(
      async ({ fullScreen, total, chunkBytes, budget, count }) => {
        const hidden = Object.entries(window.__terms)
          .filter(([, t]) => t.element.closest('.termhost').style.display === 'none')
          .slice(0, count);
        const encoder = new TextEncoder();
        const line = (i) =>
          `${i} \x1b[1;32mok\x1b[0m the quick brown fox \x1b[3m漢字かなカナ 한글\x1b[0m 🚀✅🧪 ${'─'.repeat(12)}\r\n`;
        let chunk = '';
        for (let i = 0; encoder.encode(chunk).length < chunkBytes; i++) chunk += line(i);
        // A full-screen program: alternate screen and mouse reporting, on and off.
        if (fullScreen) chunk = `\x1b[?1049h\x1b[?1000h${chunk}\x1b[?1000l\x1b[?1049l`;
        const rounds = Math.ceil(total / encoder.encode(chunk).length / hidden.length);
        const start = performance.now();
        let longest = 0;
        const observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) longest = Math.max(longest, e.duration);
        });
        observer.observe({ entryTypes: ['longtask'] });
        const measuredBefore = window.__measured;
        let done = 0;
        for (; done < rounds && performance.now() - start < budget; done++) {
          await Promise.all(hidden.map(([, t]) => new Promise((r) => t.write(chunk, r))));
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
        }
        observer.disconnect();
        return {
          hidden: hidden.length,
          size: `${hidden[0][1].cols}x${hidden[0][1].rows}`,
          bytes: done * hidden.length * encoder.encode(chunk).length,
          wallMs: Math.round(performance.now() - start),
          longestTaskMs: Math.round(longest),
          widthMeasures: window.__measured - measuredBefore,
        };
      },
      { fullScreen, total: TOTAL_BYTES, chunkBytes: CHUNK_BYTES, budget: BUDGET_MS, count: HIDDEN },
    );
    const row = { name, ...result, busyMs: Math.round(((await busy()) - before) * 1000) };
    log(JSON.stringify(row));
    return row;
  };

  const rows = [await run('scrolling', false), await run('full-screen', true)];
  for (const row of rows) {
    assert(row.hidden === HIDDEN, `${row.hidden} hidden terminals, wanted ${HIDDEN}`);
    assert(
      row.widthMeasures === 0,
      `${row.name}: ${row.widthMeasures} glyphs measured while hidden`,
    );
  }

  // What was parsed while hidden is drawn once the pane is shown.
  const sid = await page.evaluate(() => {
    const [id, term] = Object.entries(window.__terms).find(
      ([, t]) => t.element.closest('.termhost').style.display === 'none',
    );
    term.write(`\x1b[2J\x1b[H${`${'drawn after showing '.repeat(3)}\r\n`.repeat(20)}`);
    return id;
  });
  await page.locator(`[data-sessionid="${sid}"] .session__select`).first().click();
  await page.waitForFunction((id) => window.__terms[id].element.offsetWidth > 0, sid);
  // The pane draws with WebGL or the DOM renderer, so the proof is the glyphs on screen.
  const clip = await page.evaluate((id) => {
    const r = window.__terms[id].element.querySelector('.xterm-screen').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: 300 };
  }, sid);
  await pollUntil(async () => {
    const bright = await evaluateMain(
      app,
      async ({ BrowserWindow }, rect) => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        const bmp = (await win.webContents.capturePage(rect)).toBitmap();
        let n = 0;
        for (let i = 0; i + 3 < bmp.length; i += 4) {
          if (bmp[i] + bmp[i + 1] + bmp[i + 2] > 480) n++;
        }
        return n;
      },
      clip,
    );
    return bright > MIN_GLYPH_PX;
  }, 8000);
});
