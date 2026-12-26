/**
 * Slice B — git branch SWITCHER (FULL, runtime-observable).
 *
 * Drives the REAL hidden Electron app: seeds a throwaway git repo with four branches as a session
 * cwd, opens the repo head's branch chip menu, and asserts the host's safe switch semantics across
 * the IPC boundary (a mock wouldn't count). Every
 * git:refsResult / git:switchResult must echo the repo's root (docs/specs/archive/2026-09-23-mf-changes.md
 * §2.3, AC6):
 *   - git:refsResult lists every branch, current marked; the chip menu lists them, current first.
 *   - filter while idle+clean with a real pointer resting on a lower match, then Enter → the top
 *     match, not the row under the pointer, is switched to: ok=true, session.repoGit[root].branch
 *     and the chip read feat-alpha, the live region announces it; home unchanged. (The gate's
 *     cases are in packages/client/source-control/picker-menus-resting-pointer.test.ts.)
 *   - switch while the session is BUSY → ok=false reason='busy'; NO checkout ran.
 *   - switch with a DIRTY tree → ok=false reason='dirty'; NO checkout ran.
 *   - invalid (bogus) ref → ok=false reason='failed'; NO checkout ran.
 *   - a click on a row switches too.
 *
 * Captures a screenshot of the open dropdown to .autoloop/evidence/branch-switch.png.
 * Skips gracefully if git is unavailable or on non-win32 (the app/harness is Windows-only).
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  e2ePlatformSupported,
  finishScenario,
  launchApp,
  makeLog,
  openChangesTab,
  openSession,
  REPO,
  tapBridge,
} from '../../harness.mjs';

if (!e2ePlatformSupported()) {
  console.log('[branch-switch] SKIP — suite does not run on this platform (macOS)');
  await finishScenario(0);
}

function hasGit() {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
if (!hasGit()) {
  console.log('[branch-switch] SKIP — git not on PATH');
  await finishScenario(0);
}

const log = makeLog('branch-switch');
const tmps = [];
const BRANCHES = ['main', 'feat-alpha', 'feat-beta', 'fix-gamma'];
const evidenceDir = join(REPO, '.autoloop', 'evidence');
mkdirSync(evidenceDir, { recursive: true });

function git(root, args) {
  return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
}

function mkRepoWithBranches() {
  const root = mkdtempSync(join(tmpdir(), 'conduit-brsw-'));
  tmps.push(root);
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: root, stdio: 'ignore' });
  } catch {
    execFileSync('git', ['init'], { cwd: root, stdio: 'ignore' });
    git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  }
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'init']);
  for (const b of BRANCHES.slice(1)) git(root, ['branch', b]);
  return root;
}

/** Subscribe a buffer for git:refsResult / git:switchResult (the parent harness tap only
 *  captures state + term:data). Idempotent per page. */
async function tapGit(page) {
  await page.evaluate(() => {
    if (window.__gitTapped) return;
    window.__gitTapped = true;
    window.__refs = null;
    window.__switch = null;
    window.agentDeck.subscribe((m) => {
      if (m.type === 'git:refsResult') window.__refs = m;
      if (m.type === 'git:switchResult') window.__switch = m;
    });
  });
}

async function gitForSession(page, sid, root, branch, timeout = 4000) {
  return page
    .waitForFunction(
      ({ id, r, branch }) => {
        const git = (window.__sessions || []).find((x) => x.id === id)?.repoGit?.[r];
        return git?.kind === 'branch' && git.branch === branch ? git : null;
      },
      { id: sid, r: root, branch },
      { timeout },
    )
    .then((handle) => handle.jsonValue());
}

const sameRoot = (a, b) =>
  typeof a === 'string' &&
  a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

async function waitSwitch(page) {
  const handle = await page.waitForFunction(() => window.__switch ?? null, null, { timeout: 6000 });
  return handle.jsonValue();
}

async function postSwitch(page, sid, repoRoot, ref) {
  await page.evaluate(
    ({ id, root, r }) => {
      window.__switch = null;
      window.agentDeck.post({
        type: 'git:switch',
        sessionId: id,
        repoRoot: root,
        target: { kind: 'branch', ref: r },
      });
    },
    { id: sid, root: repoRoot, r: ref },
  );
  return waitSwitch(page);
}

/** Rests the real pointer on the last row, then filters so a lower match slides under it: the menu
 *  stands on the bottom bar, so a shorter list moves down. */
async function filterUnderRestingPointer(page, rows) {
  const box = await rows.last().boundingBox();
  assert(box, 'the last row should have a box');
  const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  await page.mouse.move(at.x - 30, at.y, { steps: 1 });
  await page.mouse.move(at.x, at.y, { steps: 4 });
  await page.keyboard.type('feat');
  await page.waitForFunction(
    () => document.querySelectorAll('.branch-chip-menu .git-branch-menu__row').length === 2,
    null,
    { timeout: 5000 },
  );
  // Chromium sends the stationary pointer a same-point move after layout on its own schedule;
  // sending one here makes the row under it see exactly that, without moving. Input dispatch
  // returns once the page has handled the move, and two frames let anything it set render.
  await page.evaluate(() => {
    window.__restingMoves = [];
    addEventListener(
      'pointermove',
      (e) => {
        const row = e.target instanceof Element ? e.target.closest('.git-branch-menu__row') : null;
        window.__restingMoves.push(row?.textContent?.trim() ?? null);
      },
      { capture: true },
    );
  });
  await page.mouse.move(at.x, at.y);
  const state = await page.evaluate(
    ({ x, y }) =>
      new Promise((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const list = [...document.querySelectorAll('.branch-chip-menu .git-branch-menu__row')];
            const under = document.elementFromPoint(x, y)?.closest('.git-branch-menu__row');
            resolve({
              moves: window.__restingMoves,
              labels: list.map((el) => el.textContent?.trim()),
              under: under?.matches(':hover') ? under.textContent?.trim() : null,
              active: list.findIndex((el) => el.classList.contains('ctxmenu__item--active')),
            });
          }),
        ),
      ),
    at,
  );
  log('resting pointer:', JSON.stringify(state));
  assert(
    state.moves.at(-1) === 'feat-beta',
    `the same-point move should reach feat-beta, got ${JSON.stringify(state.moves)}`,
  );
  assert(state.under === 'feat-beta', `the pointer should hover feat-beta, got ${state.under}`);
  assert(
    state.active === 0 && state.labels[0] === 'feat-alpha',
    `the top match should stay active under the resting pointer, got ${JSON.stringify(state)}`,
  );
}

let launched;
try {
  launched = await launchApp();
  const { page } = launched;
  await tapBridge(page);
  await tapGit(page);

  const repo = mkRepoWithBranches().replace(/\\/g, '/');
  const sid = await openSession(page, { path: repo });
  log('opened session on main:', sid);

  await gitForSession(page, sid, repo, 'main');
  const homeBefore = await page.evaluate(
    (id) => (window.__sessions || []).find((s) => s.id === id)?.home ?? null,
    sid,
  );
  const repoRoot = await page.evaluate(
    (id) => (window.__sessions || []).find((s) => s.id === id)?.repos?.[0]?.root ?? null,
    sid,
  );
  assert(sameRoot(repoRoot, repo), `session must detect the repo, got ${repoRoot}`);
  log('PASS: session is on branch "main" ✓');

  // ── Open the chip menu → git:refsResult lists both branches, current marked ───
  await openChangesTab(page);
  await page.waitForFunction(
    () => document.querySelector('.statusbar .branch-chip')?.disabled === false,
    null,
    { timeout: 10000 },
  );
  await page.evaluate(() => {
    window.__refs = null;
  });
  await page.locator('.statusbar .branch-chip').click();
  const refs = await page
    .waitForFunction(() => window.__refs ?? null, null, { timeout: 5000 })
    .then((h) => h.jsonValue());
  log('git:refsResult:', JSON.stringify(refs));
  for (const b of BRANCHES) assert(refs.branches.includes(b), `refs must include ${b}`);
  assert(refs.current === 'main', `current must be main, got ${refs.current}`);
  assert(sameRoot(refs.repoRoot, repoRoot), `refs must echo repoRoot, got ${refs.repoRoot}`);
  const menu = page.locator('.branch-chip-menu');
  const rows = menu.locator('.git-branch-menu__row');
  await rows.first().waitFor({ state: 'visible', timeout: 5000 });
  const rowNames = (await rows.allTextContents()).map((t) => t.trim());
  assert(
    JSON.stringify(rowNames) === JSON.stringify(BRANCHES),
    `chip menu must list the current branch, then the rest, got ${JSON.stringify(rowNames)}`,
  );
  const checked = await menu.locator('[role="menuitemradio"][aria-checked="true"]').textContent();
  assert(checked?.includes('main'), `current row must be main, got ${checked}`);
  await page.screenshot({ path: join(evidenceDir, 'branch-switch.png') });
  log('PASS: refs list every branch, current marked, repoRoot echoed ✓');

  // ── Filter under a resting pointer, then Enter, while idle + clean → the top match ──
  // The shell's startup output keeps the session busy for a busy window; the switch is only
  // "idle" once that has drained.
  await page.waitForFunction(
    (id) => !(window.__sessions || []).find((s) => s.id === id)?.busy,
    sid,
    { timeout: 15000 },
  );
  await page.evaluate(() => {
    window.__switch = null;
  });
  await filterUnderRestingPointer(page, rows);
  await page.keyboard.press('Enter');
  const r1 = await waitSwitch(page);
  log('switch idle+clean result:', JSON.stringify(r1));
  assert(r1.ok === true, `expected ok=true, got ${JSON.stringify(r1)}`);
  assert(sameRoot(r1.repoRoot, repoRoot), `switch must echo repoRoot, got ${r1.repoRoot}`);
  await gitForSession(page, sid, repo, 'feat-alpha', 5000);
  await page.waitForFunction(
    () =>
      document.querySelector('.statusbar .branch-chip .branch-chip__ref-label')?.textContent ===
      'feat-alpha',
    null,
    { timeout: 5000 },
  );
  const live = await page.locator('.statusbar .branch-chip__live').textContent();
  assert(live === 'Switched to feat-alpha', `live region must announce the switch, got "${live}"`);
  const onDisk1 = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  assert(onDisk1 === 'feat-alpha', `on-disk HEAD should be feat-alpha, got ${onDisk1}`);
  const homeAfter = await page.evaluate(
    (id) => (window.__sessions || []).find((s) => s.id === id)?.home ?? null,
    sid,
  );
  assert(homeAfter === homeBefore, 'home must be unchanged by a switch');
  log('PASS: Enter switched to the top match; home unchanged ✓');

  // ── Switch while BUSY → ok=false reason=busy, no checkout ───────────────────
  // Start a long-running process so the host marks the session busy; wait for the
  // host-pushed busy flag before posting the switch.
  await page.evaluate(
    (id) =>
      window.agentDeck.post({ type: 'term:input', sessionId: id, data: 'ping -n 6 127.0.0.1\r' }),
    sid,
  );
  await page.waitForFunction(
    (id) => !!(window.__sessions || []).find((s) => s.id === id)?.busy,
    sid,
    { timeout: 8000 },
  );
  const headBeforeBusy = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  const r2 = await postSwitch(page, sid, repoRoot, 'main');
  log('switch while busy result:', JSON.stringify(r2));
  assert(
    r2.ok === false && r2.reason === 'busy',
    `expected busy refusal, got ${JSON.stringify(r2)}`,
  );
  const headAfterBusy = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  assert(headAfterBusy === headBeforeBusy, 'no checkout may run while busy');
  assert(sameRoot(r2.repoRoot, repoRoot), `busy refusal must echo repoRoot, got ${r2.repoRoot}`);
  log('PASS: switch refused while busy, no checkout ✓');

  // Let the ping finish so the session goes idle for the dirty case.
  await page.waitForFunction(
    (id) => !(window.__sessions || []).find((s) => s.id === id)?.busy,
    sid,
    { timeout: 15000 },
  );

  // ── Switch with a DIRTY tree → ok=false reason=dirty, no checkout ───────────
  writeFileSync(join(repo, 'a.txt'), 'one\ndirty\n');
  const headBeforeDirty = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  const r3 = await postSwitch(page, sid, repoRoot, 'main');
  log('switch while dirty result:', JSON.stringify(r3));
  assert(
    r3.ok === false && r3.reason === 'dirty',
    `expected dirty refusal, got ${JSON.stringify(r3)}`,
  );
  const headAfterDirty = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  assert(headAfterDirty === headBeforeDirty, 'no checkout may run while dirty');
  assert(sameRoot(r3.repoRoot, repoRoot), `dirty refusal must echo repoRoot, got ${r3.repoRoot}`);
  log('PASS: switch refused while dirty, no checkout ✓');

  // Clean the tree back so the invalid-ref case isn't conflated with dirty.
  git(repo, ['checkout', '--', 'a.txt']);

  // ── Invalid (bogus) ref → ok=false reason=failed, no checkout ───────────────
  const headBeforeBogus = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  const r4 = await postSwitch(page, sid, repoRoot, 'totally-bogus-ref-xyz');
  log('switch bogus ref result:', JSON.stringify(r4));
  assert(
    r4.ok === false && r4.reason === 'failed',
    `expected failed refusal for unknown ref, got ${JSON.stringify(r4)}`,
  );
  const headAfterBogus = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  assert(headAfterBogus === headBeforeBogus, 'no checkout may run for an unknown ref');
  assert(sameRoot(r4.repoRoot, repoRoot), `failed refusal must echo repoRoot, got ${r4.repoRoot}`);
  log('PASS: invalid ref rejected, no checkout ✓');

  // ── A click on a row ───────────────────────────────────────────────────────
  await page.evaluate(() => {
    window.__switch = null;
  });
  await page.locator('.statusbar .branch-chip').click();
  await menu.locator('[role="menuitemradio"]', { hasText: 'main' }).click();
  const r5 = await waitSwitch(page);
  assert(r5.ok === true, `expected the clicked row to switch, got ${JSON.stringify(r5)}`);
  const onDisk5 = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  assert(onDisk5 === 'main', `on-disk HEAD should be main, got ${onDisk5}`);
  log('PASS: a clicked row switches ✓');

  log('PASS ✓ branch chip switcher: all assertions passed');
  await launched.cleanup();
  for (const p of tmps) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
  await finishScenario(0);
} catch (e) {
  const isAssertion = e?.name === 'AssertionError';
  if (isAssertion) console.log('[branch-switch] FAIL ✗', e.message);
  else console.error('[branch-switch] ERROR:', e?.message || e);
  try {
    await launched?.cleanup();
  } catch {
    /* ignore */
  }
  for (const p of tmps) {
    try {
      rmSync(p, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
  await finishScenario(isAssertion ? 1 : 2);
}
