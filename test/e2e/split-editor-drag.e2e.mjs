/**
 * split-editor-drag — v1 tab drags between editor groups (docs/specs/archive/2026-09-28-split-editor.md
 * §2.4 flows 3/4, §4 drag rows, §8 drop overlays). Every drag is a real page.mouse press → moves →
 * release, which drives the tab's native HTML5 drag (the board-sessions precedent).
 *   ED  one group: a tab dropped on the right third of the body creates group 2 and moves the tab
 *       there; the half-width edge overlay shows while hovering.
 *   BD  a tab dropped on the other group's body is appended there.
 *   SI  a tab dropped on a tab of the other strip is inserted before it.
 *   CD  Ctrl-drag onto the other strip duplicates; the source tab stays.
 *   OB  a tab dropped on its own group's body changes nothing.
 *   ES  Esc mid-drag changes nothing, and the overlays clear.
 *   XD  mid tab drag, an OS-file drag is not a tab move, and a window dragend clears the overlays.
 *   JG  Join Editor Groups (right strip menu) moves group 2's tabs to the end of group 1, drops
 *       the ones group 1 already holds, and leaves one group.
 *   PD  a panel re-dock drag is untouched: the strip background still drags the center panel, and
 *       a side panel dragged over the center arms `.centerpane--droptarget`, never a group overlay.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openSession,
  profileDir,
} from './harness.mjs';
import {
  G,
  groupCount,
  groupState,
  openFromExplorer,
  same,
  sleep,
  tabOf,
  waitShown,
} from './split-editor-helpers.mjs';

if (!e2ePlatformSupported()) {
  console.log('[split-editor-drag] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

const log = makeLog('split-editor-drag');

const repo = mkdtempSync(join(tmpdir(), 'conduit-split-drag-'));
for (const n of ['a', 'b', 'c']) writeFileSync(join(repo, `${n}.ts`), `export const ${n} = 1;\n`);
const repoArg = repo.replace(/\\/g, '/');

const center = async (locator, label, fx = 0.5, fy = 0.5) => {
  const box = await locator.boundingBox();
  assert(box, `${label}: no box`);
  return { x: box.x + box.width * fx, y: box.y + box.height * fy };
};
const body = (page, g) => page.locator(`${G(g)} > .editor-group__body`);
const tail = (page, g) => page.locator(`${G(g)} .tabbar__tail`);

/** A real mouse drag from → to; `during` runs while the pointer is held over `to`. */
async function drag(page, from, to, { ctrl = false, during } = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  if (ctrl) await page.keyboard.down('Control');
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
  }
  await sleep(100);
  await page.mouse.move(to.x + 2, to.y + 2);
  const seen = during ? await during() : undefined;
  await page.mouse.up();
  if (ctrl) await page.keyboard.up('Control');
  await sleep(300);
  return seen;
}

const overlays = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.editorgroups__drop')].map((el) => ({
      group: el.getAttribute('data-group'),
      cls: el.className,
      over: el.getAttribute('data-over'),
      width: el.getBoundingClientRect().width,
    })),
  );

const edgeOverlay = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.editorgroups__drop--edge');
    if (!el) return null;
    const after = getComputedStyle(el, '::after');
    return {
      zone: el.getBoundingClientRect().width,
      tint: after.content !== 'none' ? Number.parseFloat(after.width) : 0,
      bg: after.backgroundColor,
    };
  });

const both = async (page) => ({ g1: await groupState(page, 1), g2: await groupState(page, 2) });

async function phaseEdge(page) {
  for (const n of ['a.ts', 'b.ts', 'c.ts']) await openFromExplorer(page, n);
  assert((await groupCount(page)) === 1, 'ED: starts with one group');
  const from = await center(tabOf(page, 1, 'c.ts'), 'ED tab');
  const to = await center(body(page, 1), 'ED body', 0.88, 0.5);
  const seen = await drag(page, from, to, { during: () => edgeOverlay(page) });
  log('ED: edge overlay mid-drag', JSON.stringify(seen));
  assert(
    seen && seen.tint > 0,
    `ED: no right-half edge overlay while hovering (${JSON.stringify(seen)})`,
  );
  assert(
    Math.abs(seen.tint - seen.zone / 2) <= 2,
    `ED: the edge overlay is not half the body (${JSON.stringify(seen)})`,
  );
  await waitShown(page, 2, 'c.ts', 'ED');
  const s = await both(page);
  assert(same(s.g1.tabs, ['a.ts', 'b.ts']), `ED: group 1 still holds c.ts (${JSON.stringify(s)})`);
  assert(same(s.g2.tabs, ['c.ts']), `ED: group 2 is not [c.ts] (${JSON.stringify(s)})`);
  assert((await overlays(page)).length === 0, 'ED: overlays stay after the drop');
  log('ED ✓ a drop on the right edge creates group 2 with the tab');
}

async function phaseBodyAndStrip(page) {
  const from = await center(tabOf(page, 1, 'a.ts'), 'BD tab');
  const to = await center(body(page, 2), 'BD body');
  const seen = await drag(page, from, to, { during: () => overlays(page) });
  log('BD: overlays mid-drag', JSON.stringify(seen));
  assert(
    seen?.some((o) => o.group === '2' && o.over === 'group'),
    `BD: group 2's body tint did not show (${JSON.stringify(seen)})`,
  );
  await waitShown(page, 2, 'a.ts', 'BD');
  let s = await both(page);
  assert(
    same(s.g2.tabs, ['c.ts', 'a.ts']),
    `BD: a.ts not appended to group 2 (${JSON.stringify(s)})`,
  );
  assert(same(s.g1.tabs, ['b.ts']), `BD: a.ts still in group 1 (${JSON.stringify(s)})`);
  log('BD ✓ a drop on the other body appends');

  const bFrom = await center(tabOf(page, 1, 'b.ts'), 'SI tab');
  const bTo = await center(tabOf(page, 2, 'a.ts'), 'SI target', 0.3, 0.5);
  await drag(page, bFrom, bTo);
  await waitShown(page, 2, 'b.ts', 'SI');
  s = await both(page);
  assert(
    same(s.g2.tabs, ['c.ts', 'b.ts', 'a.ts']),
    `SI: b.ts not inserted before a.ts (${JSON.stringify(s)})`,
  );
  assert(same(s.g1.tabs, []), `SI: group 1 still holds tabs (${JSON.stringify(s)})`);
  log('SI ✓ a drop on the other strip inserts at the drop position');
}

async function phaseCtrlDuplicate(page) {
  const from = await center(tabOf(page, 2, 'b.ts'), 'CD tab');
  const to = await center(tail(page, 1), 'CD tail');
  await drag(page, from, to, { ctrl: true });
  await waitShown(page, 1, 'b.ts', 'CD');
  const s = await both(page);
  assert(same(s.g1.tabs, ['b.ts']), `CD: b.ts not duplicated into group 1 (${JSON.stringify(s)})`);
  assert(
    same(s.g2.tabs, ['c.ts', 'b.ts', 'a.ts']),
    `CD: the source tab left group 2 (${JSON.stringify(s)})`,
  );
  log('CD ✓ Ctrl-drag duplicates and keeps the source');
}

async function phaseNoOps(page) {
  const before = await both(page);
  const from = await center(tabOf(page, 2, 'a.ts'), 'OB tab');
  await drag(page, from, await center(body(page, 2), 'OB body'));
  let s = await both(page);
  assert(same(s.g1.tabs, before.g1.tabs), `OB: group 1 changed (${JSON.stringify(s)})`);
  assert(same(s.g2.tabs, before.g2.tabs), `OB: group 2 changed (${JSON.stringify(s)})`);
  log('OB ✓ a drop on its own group body changes nothing');

  const esFrom = await center(tabOf(page, 2, 'a.ts'), 'ES tab');
  const esTo = await center(body(page, 1), 'ES body');
  const seen = await drag(page, esFrom, esTo, {
    during: async () => {
      const armed = await overlays(page);
      await page.keyboard.press('Escape');
      await sleep(200);
      return { armed, after: await overlays(page) };
    },
  });
  log('ES: overlays before/after Esc', JSON.stringify(seen));
  assert(seen.armed.length > 0, 'ES: the drag never armed the group overlays');
  s = await both(page);
  assert(same(s.g1.tabs, before.g1.tabs), `ES: group 1 changed (${JSON.stringify(s)})`);
  assert(same(s.g2.tabs, before.g2.tabs), `ES: group 2 changed (${JSON.stringify(s)})`);
  assert((await overlays(page)).length === 0, 'ES: overlays stay after the cancelled drag');
  log('ES ✓ Esc mid-drag changes nothing and clears the overlays');
}

/** XD: mid tab drag, an OS-file drag over a group does not arm its drop, and a window dragend
 *  (a drag that ended where no target saw it) clears the overlays. */
async function phaseForeignDrag(page) {
  const seen = await page.evaluate(async (g1) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const drag = (type, target, dataTransfer) => {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      target.dispatchEvent(ev);
      return ev;
    };
    drag('dragstart', document.querySelector(`${g1} [role="tab"]`), new DataTransfer());
    await frame();
    await frame();
    const zone = document.querySelector('.editorgroups__drop[data-group="2"]');
    const files = new DataTransfer();
    files.items.add(new File(['x'], 'x.txt'));
    if (zone) drag('dragover', zone, files);
    await frame();
    const armed = document.querySelectorAll('.editorgroups__drop').length;
    const tint = zone?.getAttribute('data-over') ?? null;
    window.dispatchEvent(new Event('dragend'));
    await frame();
    await frame();
    return {
      armed,
      tint,
      after: document.querySelectorAll('.editorgroups__drop').length,
    };
  }, G(1));
  log('XD: foreign drag mid tab drag, then a window dragend', JSON.stringify(seen));
  assert(seen.armed > 0, 'XD: the synthetic tab drag never armed the overlays');
  assert(
    seen.tint === null,
    `XD: an OS-file drag was taken as a tab move (${JSON.stringify(seen)})`,
  );
  assert(seen.after === 0, `XD: overlays stay after a window dragend (${JSON.stringify(seen)})`);
  log('XD ✓ only a tab drag is a tab move, and the window ends a tab drag');
}

async function phaseJoin(page) {
  const before = await both(page);
  await tail(page, 2).click({ button: 'right' });
  const item = page.locator('.ctxmenu__item', { hasText: /^Join Editor Groups$/ });
  await item
    .waitFor({ timeout: 5000 })
    .catch(() => assert(false, 'JG: no Join Editor Groups item on the right strip'));
  await item.click();
  await page
    .waitForFunction(() => document.querySelectorAll('.editor-group').length === 1, null, {
      timeout: 5000,
    })
    .catch(() => assert(false, 'JG: group 2 is still there after Join'));
  const expected = [
    ...before.g1.tabs,
    ...before.g2.tabs.filter((t) => !before.g1.tabs.includes(t)),
  ];
  const s = await groupState(page, 1);
  assert(
    same(s.tabs, expected),
    `JG: group 1 is ${JSON.stringify(s.tabs)}, expected ${JSON.stringify(expected)}`,
  );
  log('JG ✓ Join appends group 2 to group 1 and drops duplicates', JSON.stringify(s.tabs));
}

async function phasePanelDock(page) {
  const stripFrom = await center(tail(page, 1), 'PD strip');
  const explorer = page.locator('.panel--explorer');
  const seenStrip = await drag(page, stripFrom, await center(explorer, 'PD explorer'), {
    during: async () => ({
      explorerArmed: await explorer.evaluate((el) => el.classList.contains('panel--droptarget')),
      groupOverlays: (await overlays(page)).length,
    }),
  });
  log('PD: strip-background drag', JSON.stringify(seenStrip));
  assert(seenStrip.explorerArmed, 'PD: the strip background no longer drags the center panel');
  assert(seenStrip.groupOverlays === 0, 'PD: a panel drag armed the group overlays');
  const x = (sel) =>
    page.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().x, sel);
  assert(
    (await x('.panel--explorer')) < (await x('.centerpane')),
    'PD: dropping the strip background on the explorer did not re-dock the center panel',
  );

  // The panel context menu is the remaining move path for the barless explorer.
  await page.locator('#right-pane').click({ button: 'right', position: { x: 8, y: 8 } });
  await page.locator('.ctxmenu').first().waitFor({ state: 'visible', timeout: 5000 });
  const labels = await page
    .locator('.ctxmenu .ctxmenu__label')
    .evaluateAll((els) => els.map((el) => el.textContent ?? ''));
  const moveAction = labels.find((label) => /Move side panel after workspace/i.test(label));
  assert(moveAction, `PD: no context-menu action moves the explorer after workspace: ${labels}`);
  await page.locator('.ctxmenu .ctxmenu__item', { hasText: moveAction }).click();
  await page.locator('.ctxmenu').first().waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(
    () => {
      const panel = document.querySelector('.panel--explorer')?.getBoundingClientRect();
      const center = document.querySelector('.centerpane')?.getBoundingClientRect();
      return !!panel && !!center && panel.left >= center.right - 1;
    },
    null,
    { timeout: 10000 },
  );
  log('PD ✓ center strip drag and context-menu explorer re-dock');
}

let launched = null;
let code = 0;
try {
  launched = await launchApp({
    userDataDir: profileDir('split-drag'),
  });
  const { page } = launched;
  await openSession(page, { path: repoArg });
  await phaseEdge(page);
  await phaseBodyAndStrip(page);
  await phaseCtrlDuplicate(page);
  await phaseNoOps(page);
  await phaseForeignDrag(page);
  await phaseJoin(page);
  await phasePanelDock(page);
  log('PASS ✓ split-editor-drag: all assertions passed');
} catch (e) {
  if (e?.name === 'AssertionError') {
    console.log('[split-editor-drag] FAIL ✗', e.message);
    code = 1;
  } else {
    console.error('[split-editor-drag] ERROR:', e?.message || e);
    if (e?.stack) console.error(e.stack);
    code = 2;
  }
}
try {
  await launched?.cleanup();
} catch {
  /* already gone */
}
await finishScenario(code);
