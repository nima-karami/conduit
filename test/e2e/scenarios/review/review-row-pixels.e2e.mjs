/**
 * Review row contrast on REAL composited pixels, per theme (spec 2026-08-31-review-fidelity
 * §3, AC-T2.1 / AC-T2.2 / blockers Q1 and Q7).
 *
 * The theme is seeded into a fresh profile: the diff body's surface comes from the SETTINGS'
 * `surfaceColor`, not from `--code-base`, so poking `data-theme` would leave the surface behind.
 * Every row must equal its token composite exactly, which is what the unit-test model claims.
 *
 * GOTCHA (CLAUDE.md): the runner serves ./out — run `npm run build` first. Close via closeApp.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openReview,
  openSession,
  profileDir,
} from '../../harness.mjs';
import { decodePng, hex, pxAt } from '../../png.mjs';
import { contrast, installRowProbe, toHex } from '../../row-color.mjs';

const THEMES = ['liquid-night'];

const V1 = ['const greeting = "hello world";', 'function old() {', '  return 1;', '}', ''].join(
  '\n',
);
const V2 = [
  '// a friendly greeting',
  'const greeting = "hello there";',
  'function shiny(count: number): number {',
  '  return count * 2;',
  '}',
  '',
].join('\n');

const shotDir = join(process.env.TEMP || tmpdir(), 'claude-scratch', 'rf');
const log = makeLog('review-row-pixels');

const ch = (s) => [1, 3, 5].map((i) => Number.parseInt(s.slice(i, i + 2), 16));
const near = (a, b, tol) => ch(a).every((v, i) => Math.abs(v - ch(b)[i]) <= tol);
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-rowpx-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir });
  writeFileSync(join(dir, 'app.ts'), V1);
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir });
  writeFileSync(join(dir, 'app.ts'), V2);
  return dir;
}

function seedProfile(theme) {
  const dir = profileDir();
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ version: 1, settings: { theme, restoreSessions: false } }),
  );
  return dir;
}

/** Row rects, kinds, and the right edge of the widest glyph run, so a scan can pick a band that
 *  holds no text on ANY row — an antialiased glyph halo is a colour of its own and would be read
 *  as a surface. */
const readGeometry = () => {
  const card = document.querySelector('.review .rcard[data-path="app.ts"]');
  const rows = [...card.querySelectorAll('.rline')];
  const rs = rows.map((r) => r.getBoundingClientRect());
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return {
    clip: {
      x: Math.max(0, x),
      y: Math.max(0, y),
      width: Math.max(...rs.map((r) => r.right)) - x,
      height: Math.max(...rs.map((r) => r.bottom)) - y,
    },
    rows: rows.map((r, i) => ({
      kind: r.className.includes('--add') ? 'add' : r.className.includes('--del') ? 'del' : 'ctx',
      cy: rs[i].y + rs[i].height / 2 - y,
    })),
    textRight: Math.max(
      ...rows.map((r) => {
        const t = r.querySelector('.rline__text');
        if (!t?.firstChild) return 0;
        const range = document.createRange();
        range.selectNodeContents(t);
        return range.getBoundingClientRect().right - x;
      }),
    ),
  };
};

/** Per-row dominant background (in a text-free band) and leading-edge pixel. */
async function sample(page, geom, path) {
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path, clip: geom.clip });
  const img = decodePng(readFileSync(path));
  const from = Math.min(img.w - 8, Math.ceil(geom.textRight) + 3);
  return geom.rows
    .map((r) => ({ kind: r.kind, y: Math.round(r.cy) }))
    .filter((r) => r.y >= 0 && r.y < img.h)
    .map((r) => {
      const counts = new Map();
      for (let x = from; x < img.w; x++) {
        const px = hex(pxAt(img, x, r.y));
        counts.set(px, (counts.get(px) ?? 0) + 1);
      }
      const [px, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      return {
        kind: r.kind,
        bg: px,
        pct: Math.round((n / (img.w - from)) * 100),
        edge: hex(pxAt(img, 1, r.y)),
      };
    });
}

async function measure(theme, root) {
  const launched = await launchApp({ userDataDir: seedProfile(theme) });
  const { app, page } = launched;
  try {
    await openSession(page, { path: root.replace(/\\/g, '/') });
    await openReview(page);
    await page.waitForFunction(
      () => {
        const c = document.querySelector('.review .rcard[data-path="app.ts"]');
        return (
          !!c && !c.querySelector('.still-water[aria-busy="true"]') && !!c.querySelector('.rline')
        );
      },
      null,
      { timeout: 20000 },
    );
    const booted = await page.evaluate(() => document.documentElement.dataset.theme);
    assert(booted === theme, `profile should have booted on ${theme}; got ${booted}`);

    await installRowProbe(page);
    const tokens = await page.evaluate(() =>
      window.__conduitRowProbe(document.querySelector('.review .rcard[data-path="app.ts"]')),
    );
    const geom = await page.evaluate(readGeometry);
    const rows = await sample(page, geom, join(shotDir, `rows-${theme}.png`));
    log(`${theme}: ${JSON.stringify(rows)}`);
    return { theme, tokens, rows };
  } finally {
    await closeApp(app, page).catch(() => {});
    await launched.cleanup().catch(() => {});
  }
}

async function main() {
  const root = makeRepo();
  const results = [];
  for (const theme of THEMES) results.push(await measure(theme, root));

  for (const { theme, tokens, rows } of results) {
    const modelled = {
      add: toHex(tokens.addRow),
      del: toHex(tokens.delRow),
      ctx: toHex(tokens.ctxRow),
    };

    // 1/255 of slack for rounding.
    for (const row of rows) {
      assert(
        near(row.bg, modelled[row.kind], 1),
        `${theme}: a ${row.kind} row sampled ${row.bg} but the tokens composite to ${modelled[row.kind]}`,
      );
    }

    // AC-T2.1.
    const crAdd = contrast(ch(modelled.add), ch(modelled.ctx));
    const crDel = contrast(ch(modelled.del), ch(modelled.ctx));
    log(
      `${theme}: add ${modelled.add} ${crAdd}:1 · del ${modelled.del} ${crDel}:1 · ctx ${modelled.ctx}`,
    );
    // 1.295 / 1.125 is 1.30 / 1.14 at the 2 dp the criterion is published in.
    assert(crAdd >= 1.295, `${theme}: added row is only ${crAdd}:1 against an unchanged row`);
    assert(crDel >= 1.125, `${theme}: deleted row is only ${crDel}:1 against an unchanged row`);

    // The design's rows are plain: the wash runs to the row's edge, with no bar over it.
    assert(
      rows.every((r) => near(r.edge, modelled[r.kind], 1)),
      `${theme}: a row's leading edge must be its own wash; got ${JSON.stringify(rows)}`,
    );
  }
  log(`screenshots under ${shotDir}`);
  log('PASS ✓');
}

if (!e2ePlatformSupported()) {
  console.log('[review-row-pixels] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

main().then(
  () => finishScenario(0),
  async (e) => {
    if (e?.name === 'AssertionError') {
      log('FAIL ✗', e.message);
      return await finishScenario(1);
    }
    console.error('[review-row-pixels] ERROR:', e?.message || e);
    if (e?.stack) console.error(e.stack);
    finishScenario(2);
  },
);
