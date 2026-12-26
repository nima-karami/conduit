/**
 * An action overlay that is invisible must also be untouchable.
 *
 * Row/card actions in this app are kept mounted at `opacity: 0` and faded in on hover, which
 * avoids the reflow that display-toggling would cause — but without `pointer-events` gating they
 * stay hit-testable while invisible. `document.elementFromPoint` over a RESTING row then returns
 * a button nobody can see, and the two worst cases were destructive: the change row's *discard*
 * and the session card's *kill*.
 *
 * The invariant needs no knowledge of the fix: over a row nothing is hovering, nothing that is
 * effectively invisible may be the hit target.
 *
 * The sibling defect — a tooltip rendered over its own trigger (Monaco's find-widget
 * "Close (Escape)" label) — is NOT asserted here: Monaco raises that tooltip only when the OS
 * window is genuinely focused, and this suite runs hidden on purpose.
 * `packages/client/workbench/hover-overlays.test.ts` is its gate. See docs/runs/2026-08-17-hover-obstruction/.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, launchApp, openSession, runScenario, showRightView } from '../../harness.mjs';
import { assertNamesClear, row, setSidebarWidth } from '../../helpers/sidebar-tree-helpers.mjs';
import { longPress, tap } from '../../helpers/touch.mjs';

/**
 * A repo with exactly one working-tree change, so the Changes tab has a row to probe. Opening
 * the checkout under test instead made the scenario pass or error on whether its tree was dirty.
 */
function repoWithOneChange() {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-hover-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@t.t');
  git('config', 'user.name', 'T');
  writeFileSync(join(dir, 'alpha.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'seed');
  writeFileSync(join(dir, 'alpha.txt'), 'one changed\n');
  return dir;
}

/**
 * What is actually hit at (x,y). Opacity is the EFFECTIVE value — the product up the ancestor
 * chain — because these overlays fade the *container* (`.change__row-actions`) while the button
 * inside it still computes to opacity 1. Reading the button's own value silently false-passes.
 */
const hitAt = (page, x, y) =>
  page.evaluate(
    ([px, py]) => {
      const el = document.elementFromPoint(px, py);
      if (!el) return null;
      const btn = el.closest('button, [role="button"], a');
      let effective = 1;
      for (let e = btn ?? el; e && e !== document.documentElement; e = e.parentElement) {
        effective *= Number(getComputedStyle(e).opacity);
      }
      return {
        el: `${el.tagName}.${el.className || ''}`.slice(0, 70),
        button: btn ? `${btn.tagName}.${btn.className || ''}`.slice(0, 70) : null,
        opacity: effective,
      };
    },
    [x, y],
  );

/** Wait for the row's :hover to flip, then land its transitions — a hidden window never ticks them. */
const settleHover = (page, hovered) =>
  page.waitForFunction(
    (want) => {
      if (!!document.querySelector('[data-agent-tree] .session:hover') !== want) return false;
      for (const a of document.getAnimations()) {
        // A looping animation (a spinner) has no end to jump to; only transitions need settling.
        if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
      }
      return true;
    },
    hovered,
    { timeout: 5000 },
  );

/** Park the pointer somewhere inert so nothing is hovered. */
const restPointer = async (page) => {
  await page.mouse.move(4, 420);
  await settleHover(page, false);
};

/**
 * Sweep a row's right edge at several heights; a card's height differs between rest and hover, so
 * probing only the mid-line can sail straight past the control being guarded.
 */
async function invisibleHitAlongRightEdge(page, box, from = 8, to = 90, step = 6) {
  for (const fy of [0.25, 0.5, 0.75]) {
    for (let dx = from; dx <= to; dx += step) {
      const h = await hitAt(page, box.x + box.width - dx, box.y + box.height * fy);
      if (h?.button && h.opacity === 0) return { dx, fy, ...h };
    }
  }
  return null;
}

runScenario('hover-obstruction', async ({ page, log }) => {
  await openSession(page, { path: repoWithOneChange() });

  await showRightView(page, 'changes');
  const change = page.locator('.change').first();
  await change.waitFor({ state: 'attached', timeout: 20000 });
  await restPointer(page);
  const changeHit = await invisibleHitAlongRightEdge(page, await change.boundingBox());
  log('resting change row:', JSON.stringify(changeHit ?? 'clean'));
  assert(
    !changeHit,
    `a resting change row exposed an invisible control: ${changeHit?.button} at ${changeHit?.dx}px from its right edge`,
  );
  log('resting change row exposes no invisible actions ✓');

  const card = page.locator('[data-agent-tree] .session').first();
  await card.waitFor({ state: 'attached', timeout: 10000 });
  await restPointer(page);
  const cardHit = await invisibleHitAlongRightEdge(page, await card.boundingBox());
  log('resting session card:', JSON.stringify(cardHit ?? 'clean'));
  assert(
    !cardHit,
    `a resting session card exposed an invisible control: ${cardHit?.button} at ${cardHit?.dx}px from its right edge`,
  );
  log('resting session card exposes no invisible actions ✓');

  // The other half of the fix: gating the pointer must not disable the control. A
  // `pointer-events: none` with no matching `auto` on the reveal leaves these buttons
  // permanently dead, and the at-rest assertions above would still pass. Asserted on computed
  // style rather than by hit-testing, because the card's height changes on hover.
  await card.hover();
  await settleHover(page, true);
  const revealed = await page.evaluate(() => {
    const kill = document.querySelector('[data-agent-tree] .session .session__kill');
    if (!kill) return null;
    const cs = getComputedStyle(kill);
    return { pe: cs.pointerEvents, opacity: Number(cs.opacity) };
  });
  log('hovered session card kill button:', JSON.stringify(revealed));
  assert(revealed, 'precondition: the first session card should offer a kill button');
  assert(
    revealed.pe === 'auto' && revealed.opacity > 0,
    `hovering must make the kill button usable again — got pointer-events: ${revealed.pe}, opacity ${revealed.opacity}`,
  );
  log('hovered session card actions are reachable ✓');

  // The row's Pin (and ×) take the age's slot on hover (sidebar-agent-tree spec §6). At rest the
  // age is what shows there and no invisible button may be hit over it; revealed, a REAL pointer
  // at Pin's centre must land on Pin, and the age gives up its slot.
  await restPointer(page);
  const rowBox = await card.boundingBox();
  const resting = await page.evaluate(() => {
    const row = document.querySelector('[data-agent-tree] .session');
    const age = row?.querySelector('.session__age');
    if (!age) return null;
    const r = age.getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      ageShown: getComputedStyle(age).visibility === 'visible',
    };
  });
  assert(resting, 'precondition: the resting row should show its state age');
  assert(resting.ageShown, 'at rest the row shows its age, not its actions');
  const ageHit = await hitAt(page, resting.x, resting.y);
  log('resting row over its age:', JSON.stringify(ageHit));
  assert(
    !(ageHit?.button && ageHit.opacity === 0),
    `a resting row exposed an invisible control over its age: ${ageHit?.button}`,
  );
  log('resting row exposes no invisible Pin/× over its age ✓');

  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  await settleHover(page, true);
  const pin = await page.evaluate(() => {
    const row = document.querySelector('[data-agent-tree] .session');
    const btn = row?.querySelector('.session__pin');
    if (!btn) return null;
    // In the hidden e2e window a CSS transition's timeline never ticks; read its end state.
    for (const a of btn.getAnimations()) a.finish();
    const cs = getComputedStyle(btn);
    const r = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      pe: cs.pointerEvents,
      opacity: Number(cs.opacity),
      hitIsPin: !!hit && btn.contains(hit),
      label: btn.getAttribute('aria-label'),
      ageHidden: !row.querySelector('.session__age').checkVisibility({ visibilityProperty: true }),
    };
  });
  log('hovered row Pin:', JSON.stringify(pin));
  assert(pin, 'precondition: the row should render a Pin button');
  assert(pin.label === 'Pin to top', `Pin's accessible name, got ${pin.label}`);
  assert(
    pin.pe === 'auto' && pin.opacity > 0,
    `hovering the row must make Pin usable — got pointer-events: ${pin.pe}, opacity ${pin.opacity}`,
  );
  assert(pin.hitIsPin, 'the revealed Pin is not the hit target at its own centre');
  assert(pin.ageHidden, 'the age should give its slot to the actions while the row is hovered');
  log('hovered row Pin is reachable ✓');

  await touchRow(log);
});

/** Which of the row's parts are drawn, and the room its name has. */
const drawn = (rowEl) => {
  const shows = (selector) => {
    const el = rowEl.querySelector(selector);
    if (!el) return false;
    for (const a of el.getAnimations()) a.finish();
    const box = el.getBoundingClientRect();
    return box.width > 0 && getComputedStyle(el).opacity !== '0';
  };
  // A clipped ancestor leaves a button its own box, so the actions are read by their holder.
  return {
    actions: rowEl.querySelector('.session__acts').getBoundingClientRect().width > 0,
    age: shows('.session__age'),
    machine: shows('.session__machine'),
    name: rowEl.querySelector('.session__name').getBoundingClientRect().width,
  };
};

/** With no mouse the name comes first, and Pin and Close are a long press away. */
async function touchRow(log) {
  const launched = await launchApp({ touch: true, openFolder: false });
  try {
    const { page } = launched;
    assert(
      await page.evaluate(() => matchMedia('(hover: none)').matches),
      'precondition: a window with no mouse',
    );
    const sid = await openSession(page, { path: repoWithOneChange() });
    const card = row(page, sid);
    await card.waitFor({ state: 'visible', timeout: 10_000 });
    const atRest = async (what) => {
      const seen = await card.evaluate(drawn);
      assert(
        !seen.actions && !seen.machine && seen.age,
        `${what}: a touch row is its mark, name and age: ${JSON.stringify(seen)}`,
      );
      return seen;
    };

    for (const [width, least] of [
      [180, 60],
      [264, 120],
    ]) {
      await setSidebarWidth(page, width);
      const { name } = await atRest(`${width}px pane`);
      assert(name >= least, `${width}px pane: the name has ${name}px, want ${least}`);
      await assertNamesClear(page, [sid], `touch, ${width}px pane`);
    }
    await tap(page, card);
    await atRest('after a tap');
    log('touch row: mark, name and age; the name has room at 180 and 264px ✓');

    const menu = page.locator('.ctxmenu').first();
    const item = (name) => page.getByRole('menuitem', { name, exact: true });
    await longPress(page, card, menu);
    await item('Close').waitFor({ state: 'visible', timeout: 5_000 });
    await tap(page, item('Pin to top'));
    await menu.waitFor({ state: 'detached', timeout: 5_000 });
    await longPress(page, card, menu);
    await item('Unpin').waitFor({ state: 'visible', timeout: 5_000 });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached', timeout: 5_000 });
    log('a long press opens the row menu, with Pin and Close ✓');

    await card.focus();
    await page.keyboard.press('End');
    const keyed = await card.evaluate(drawn);
    assert(keyed.actions, `keyboard focus shows Pin and Close: ${JSON.stringify(keyed)}`);
    log('the keyboard still reaches the row actions ✓');
  } finally {
    await launched.cleanup();
  }
}
