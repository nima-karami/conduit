/**
 * Visual verification harness — drives the REAL built app and captures what a user would see.
 *
 *   node test/e2e/visual/shoot.mjs                       # every scene, current default theme
 *   node test/e2e/visual/shoot.mjs --theme=liquid-night review   # one scene, one theme
 *   node test/e2e/visual/shoot.mjs --theme=all workspace review
 *   node test/e2e/visual/shoot.mjs --theme=all           # on a Mac: the mac-* and update-* scenes
 *   node test/e2e/visual/shoot.mjs --out=C:/tmp/shots --size=1320x820
 *   node test/e2e/visual/shoot.mjs --conduit-network --out=.shots/network
 *   node test/e2e/visual/shoot.mjs --conduit-network --storybook-dir=tools/storybook/out/site --theme=dark sessions-phone
 *
 * Shots default to 1320×820 — the design frames' native size, so a capture and
 * `docs/design-handoff/revamp/frames/*.png` can be compared side by side at 1:1.
 *
 * Gotchas this encodes (each cost a debugging cycle):
 *   - The window launches hidden (CONDUIT_E2E=1). Visible windows steal focus and the
 *     quit-guard dialog hangs an unattended run.
 *   - The theme is pre-seeded into the profile's settings.json rather than clicked in the UI:
 *     a theme swap only mutates CSS custom properties, which does NOT invalidate a hidden
 *     window's cached compositor layers, so a screenshot taken after an in-app switch shows
 *     the PREVIOUS theme. Seeding means the first paint is already correct.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { THEMES as REGISTRY } from '../../../packages/workspace/themes/registry.ts';
import { evaluateMain } from '../main-process-patch.mjs';
import { EXIT_NOT_RUN } from '../platform.mjs';
import { ensureFixtureRepo } from './fixture-repo.mjs';
import { LOADING_SCENES, selectMacAppScenes, selectScenes } from './shoot-selection.mjs';

// Some imported scenarios use launchApp's inherited environment.
process.env.CONDUIT_E2E = '1';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const THEMES = REGISTRY.map(({ id }) => id);

// ── args ─────────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const outDir = flag('out', join(HERE, '..', '..', '..', '.shots'));
const themeArg = flag('theme', '');
const [width, height] = flag('size', '1320x820').split('x').map(Number);
const wanted = argv.filter((a) => !a.startsWith('--'));
if (argv.includes('--conduit-network')) {
  const { captureConduitNetwork } = await import('./conduit-network-capture.mjs');
  const storybook = flag(
    'storybook-dir',
    fileURLToPath(new URL('../../../tools/storybook/out/site', import.meta.url)),
  );
  const size = flag('size', '');
  if (size && (!/^\d+x\d+$/.test(size) || width < 1 || height < 1))
    throw new Error('Expected --size=WIDTHxHEIGHT');
  await captureConduitNetwork({
    storybook,
    output: outDir,
    wanted,
    theme: themeArg,
    viewport: size ? { width, height } : undefined,
  });
  process.exit(0);
}
const { scenes: macAppScenes, refused } = selectMacAppScenes(wanted, process.platform);
if (refused.length) {
  for (const name of refused) console.error(`[shoot] NOT RUN ${name}: it needs macOS`);
  process.exit(EXIT_NOT_RUN);
}

// ── scene registry ───────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForOpenAnimations(page) {
  await page.evaluate(async () => {
    const animations = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return timing && Number.isFinite(timing.endTime);
    });
    await Promise.allSettled(animations.map((animation) => animation.finished));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function seedLibraryScene({ page, libraryHome }, missing) {
  const folders = ['claude-skills', 'nimbus-skills', 'notes', 'home-repo', 'design'];
  if (missing) folders.push('moved-notes');
  for (const name of folders) mkdirSync(join(libraryHome, name), { recursive: true });
  for (const dir of ['code-review', 'design-iterations', 'feature-spec', 'humanize-writing']) {
    const path = join(libraryHome, 'claude-skills', dir);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'SKILL.md'), `# ${dir}`);
  }
  for (const dir of ['kit', 'rounds', 'flows', 'system', 'tools']) {
    const path = join(libraryHome, 'design', dir);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'README.md'), `# ${dir}`);
  }
  writeFileSync(join(libraryHome, 'claude-skills', '.env.local'), 'EXAMPLE=sample');
  writeFileSync(join(libraryHome, 'nimbus-skills', 'README.md'), '# Nimbus');
  writeFileSync(join(libraryHome, 'nimbus-skills', 'banner.png'), Buffer.from([0, 8, 9]));
  writeFileSync(join(libraryHome, 'notes', 'Release checklist.md'), '# Release checklist');
  writeFileSync(join(libraryHome, 'home-repo', 'README.md'), '# Home repo');
  writeFileSync(join(libraryHome, 'UX.md'), '# UX');
  const source = (id, name, kind = 'folder', path = name) => ({
    id: `s-0000000${id}`,
    name,
    kind,
    path: join(libraryHome, path),
    exclude: [],
  });
  const collections = [
    {
      id: 'c-00000001',
      name: 'Skills',
      sources: [source(1, 'claude-skills'), source(2, 'nimbus-skills')],
    },
    {
      id: 'c-00000002',
      name: 'Notes',
      sources: [source(3, 'notes', 'folder', missing ? 'moved-notes' : 'notes')],
    },
    { id: 'c-00000003', name: 'Home repo', sources: [source(4, 'home-repo')] },
    {
      id: 'c-00000004',
      name: 'Design refs',
      sources: [source(5, 'design'), source(6, 'UX.md', 'file')],
    },
  ];
  const result = await page.evaluate(
    async ({ collections, missing }) => {
      const { config } = await window.agentDeck.library.get();
      return window.agentDeck.library.save({
        ...config,
        collections,
        roleCollections: {
          lead: ['c-00000001', 'c-00000002', 'c-00000003'],
          worker: missing ? ['c-00000001', 'c-00000004'] : ['c-00000001'],
        },
      });
    },
    { collections, missing },
  );
  assert(result.ok, `Library fixture save failed: ${JSON.stringify(result)}`);
  if (missing) rmSync(join(libraryHome, 'moved-notes'), { recursive: true });
}

async function captureBackground({ page, shot, dismiss }, id, name) {
  await dismiss();
  await openAccountSettings(page);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radio', { name, exact: true }).click();
  await page.locator('.settings-page__back').click();
  await settingsGone(page);
  await motionAtRest(page, 'the workbench');
  await page.locator('[data-scene="drawn"], [data-scene="off"]').waitFor({ state: 'attached' });
  await page.mouse.move(0, 0);
  await shot(`background-${id}`);
}

async function captureLibrary(ctx, scene) {
  const { page, app, shot, libraryHome } = ctx;
  const viewAs = scene === 'settings-library-view-as';
  await seedLibraryScene(ctx, viewAs);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  if (!(await settings.isVisible())) await harness.openAccountSettings(page);
  await settings.getByRole('button', { name: 'Library', exact: true }).click();
  const library = settings.getByRole('region', { name: 'Library', exact: true });
  const button = (name) => library.getByRole('button', { name, exact: true });
  const collection = (name) => library.getByRole('option', { name: new RegExp(`^${name}`) });
  if (await button('Exit view').isVisible()) await button('Exit view').click();
  await collection(
    scene === 'settings-library-exclude' || scene === 'settings-mcp-roles-library'
      ? 'Design refs'
      : 'Skills',
  ).click();

  if (scene === 'settings-library-exclude') {
    const actions = button('Actions for rounds');
    await actions.locator('xpath=ancestor::tr').hover();
    await actions.click();
    await page.getByRole('menuitem', { name: /Exclude this folder/ }).waitFor({ state: 'visible' });
    assert(
      await page.getByRole('menu').evaluate((menu) => {
        const rect = menu.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth;
      }),
      'The row menu fits inside the window',
    );
  } else if (viewAs) {
    await button('View as ▾').click();
    await page.getByRole('menuitemradio', { name: 'Worker' }).click();
    await library
      .getByRole('region', { name: 'Problems' })
      .getByText(/moved-notes/)
      .waitFor({ state: 'visible' });
    await library
      .getByRole('row', { name: /Home repo.*not readable by Worker/ })
      .waitFor({ state: 'visible' });
  } else if (scene === 'settings-mcp-roles-library') {
    await button('Choose who reads it').click();
    await library.getByRole('checkbox', { name: 'Worker', exact: true }).check();
    await settings.getByRole('button', { name: 'MCP', exact: true }).click();
    await settings.getByRole('tab', { name: 'Roles', exact: true }).click();
    const drawer = settings.getByRole('complementary', { name: 'Worker', exact: true });
    if (!(await drawer.isVisible())) await settings.getByRole('row', { name: /^Worker/ }).click();
    await drawer.getByRole('checkbox', { name: 'Design refs', checked: true }).waitFor();
    await settings
      .getByRole('row', { name: /^Worker/ })
      .getByRole('cell', { name: 'Design refs, Skills' })
      .waitFor({ state: 'visible' });
  } else if (scene === 'settings-library-warning') {
    await evaluateMain(
      app,
      (_electron, path) => globalThis.__pickDirHook.queue([path]),
      libraryHome,
    );
    await button('Add folder…').click();
    await page
      .getByRole('alertdialog', { name: 'Share this folder?' })
      .getByText(/shares everything under your home folder/)
      .waitFor({ state: 'visible' });
  } else {
    await library.getByText('.env.local', { exact: true }).waitFor({ state: 'visible' });
    await library
      .locator('.library-tree-label')
      .getByText('nimbus-skills', { exact: true })
      .click();
    await library.getByText('banner.png', { exact: true }).waitFor({ state: 'visible' });
  }
  await waitForOpenAnimations(page);
  await shot(scene);
  if (scene === 'settings-library-warning')
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();
}

const isLibraryScene = (name) =>
  name.startsWith('settings-library') || name === 'settings-mcp-roles-library';

/**
 * Each scene gets `{ page, app, shot, click, clickText, type, key, repo }`
 * and captures one or more shots. Keep scene names stable — lanes cite them as evidence.
 */
async function shootAllConstructs({ page, open, shot, nap }, name, fraction) {
  await open('all-constructs.md');
  await nap(2500);
  if (fraction > 0) {
    await page.evaluate((f) => {
      let el = document.querySelector('.markdown');
      while (el && el.scrollHeight <= el.clientHeight) el = el.parentElement;
      if (el) el.scrollTop = (el.scrollHeight - el.clientHeight) * f;
    }, fraction);
    await nap(1200);
  }
  await shot(name);
}

async function captureAttention(
  { app, page, shot, dismiss, sessionId },
  name,
  { history, read, messages } = {},
) {
  await dismiss();
  const thread = (threadId, subject, firstLine, minutes, unreadForYou, urgent = false) => ({
    threadId,
    subject,
    firstLine,
    participants: ['you', 'claude-1'],
    lastAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    unreadForYou,
    unreadFor: unreadForYou ? ['you'] : [],
    messageCount: 1,
    paused: false,
    topPriority: urgent ? 'urgent' : 'normal',
  });
  const threads = [
    thread('approval', 'Fix login redirect', 'Publish the catalogue?', 5, true, true),
    thread('auth', 'Check auth regressions', 'All redirect tests pass', 11, !read),
    thread('search', 'Try the new search index', 'The index is ready', 26, !read),
    thread('prune', 'Prune old previews', 'Finished', 180, false),
  ];
  const attention = threads
    .filter((t) => t.unreadForYou)
    .map((t) => ({
      id: `message-to-you:you:${t.threadId}`,
      reason: 'message-to-you',
      handle: 'claude-1',
      sessionId: null,
      threadId: t.threadId,
      messageId: null,
      at: t.lastAt,
      urgent: t.topPriority === 'urgent',
      senders: [sessionId],
    }));
  await evaluateMain(
    app,
    ({ BrowserWindow }, state) => {
      BrowserWindow.getAllWindows()[0].webContents.send('to-webview', { type: 'mcp:state', state });
    },
    {
      enabled: true,
      sessions: {
        [sessionId]: {
          handle: 'claude-1',
          unread: 0,
          urgent: 0,
          paused: false,
          unavailable: null,
          connected: true,
          gate: null,
        },
      },
      native: {},
      notConnected: {},
      threads,
      attention,
      requests: { open: [], ended: [] },
      quiet: { sessions: {}, threads: {} },
      awaitingApproval: [],
      switchable: [],
      youUnread: attention.length,
      youUrgent: 1,
      youUnreadByThread: [],
      waitingAsks: 0,
    },
  );
  if (messages) {
    const { showRightView } = await import('../harness.mjs');
    await showRightView(page, 'messages');
    await page.locator('#right-pane .panel-head [role="toolbar"]').waitFor();
  } else {
    await page.locator('.needs-bell').click();
    await page.locator('.needs-dialog .attention-row').first().waitFor();
    if (history) await page.getByRole('button', { name: 'History', exact: true }).click();
  }
  await waitForOpenAnimations(page);
  await shot(name);
}

const SCENES = {
  async 'bell-1'(ctx) {
    await captureAttention(ctx, 'bell-1');
  },
  async 'bell-2'(ctx) {
    await captureAttention(ctx, 'bell-2', { history: true });
  },
  async 'bell-3'(ctx) {
    await captureAttention(ctx, 'bell-3', { history: true, read: true });
  },
  async 'bell-4'(ctx) {
    await captureAttention(ctx, 'bell-4', { read: true });
  },
  async 'messages-panel'(ctx) {
    await captureAttention(ctx, 'messages-panel', { messages: true });
  },
  async 'settings-mcp-roles-library'(ctx) {
    await captureLibrary(ctx, 'settings-mcp-roles-library');
  },
  async 'settings-library'(ctx) {
    await captureLibrary(ctx, 'settings-library');
  },
  async 'settings-library-exclude'(ctx) {
    await captureLibrary(ctx, 'settings-library-exclude');
  },
  async 'settings-library-view-as'(ctx) {
    await captureLibrary(ctx, 'settings-library-view-as');
  },
  async 'settings-library-warning'(ctx) {
    await captureLibrary(ctx, 'settings-library-warning');
  },
  async 'sidebar-session-tree'({ page, shot }) {
    const dirs = mkdtempSync(join(tmpdir(), 'conduit-sidebar-shots-'));
    const rows = [];
    try {
      for (const name of ['Lead', 'Helper', 'Reviewer']) {
        const path = join(dirs, name);
        mkdirSync(path);
        const id = await openSession(page, { path });
        rows.push({ id, row: page.locator(`[data-agent-tree] .session[data-sessionid="${id}"]`) });
      }
      const [lead, helper, reviewer] = rows;
      await helper.row.locator('[data-agent-action="select"]').click();
      await reviewer.row.locator('[data-agent-action="select"]').click({ modifiers: ['Control'] });
      await reviewer.row.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Close 2 sessions', exact: true }).waitFor();
      await shot('sidebar-bulk-menu');

      const move = page.getByRole('menuitem', { name: 'Move under…', exact: true });
      await move.hover();
      await page.getByRole('menuitem', { name: 'Top level', exact: true }).waitFor();
      await shot('sidebar-move-under');
      await page.getByRole('menuitem', { name: 'Lead', exact: true }).click();
      await page.waitForFunction(
        ({ id, parent }) =>
          window.__sessions.some((session) => session.id === id && session.treeParentId === parent),
        { id: helper.id, parent: lead.id },
      );

      const box = await helper.row.boundingBox();
      assert(box, 'helper row must be visible');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      try {
        await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 2, { steps: 4 });
        const drop = page.locator('[data-agent-root-drop]');
        await drop.waitFor();
        const target = await drop.boundingBox();
        assert(target, 'top-level drop target must be visible');
        const x = target.x + target.width / 2;
        const y = target.y + target.height / 2;
        await page.mouse.move(x, y, { steps: 6 });
        await page.mouse.move(x + 1, y);
        await drop.and(page.locator('.agent-tree-drop--active')).waitFor();
        await shot('sidebar-top-level-drop');
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
      } finally {
        await page.keyboard.press('Escape');
        await page.mouse.up();
      }

      await page.evaluate((id) => window.agentDeck.post({ type: 'kill', id }), lead.id);
      await helper.row
        .and(page.locator('[aria-level="2"][title*="Parent closed or unavailable"]'))
        .waitFor();
      await helper.row.hover();
      await shot('sidebar-promoted-orphan');
    } finally {
      const ids = rows.map(({ id }) => id);
      await page.evaluate((ids) => {
        for (const id of ids) window.agentDeck.post({ type: 'kill', id });
      }, ids);
      await page.waitForFunction(
        (ids) => (window.__sessions ?? []).every((s) => !ids.includes(s.id)),
        ids,
      );
      rmSync(dirs, { recursive: true, force: true });
    }
  },

  async workspace({ shot, term, sleep: nap }) {
    await term('git log --oneline -5\r');
    await nap(2500);
    await shot('workspace');
  },

  /**
   * The sessions rail with its states side by side. Nothing is faked: each card is a real
   * PTY driven into its state, so the shot shows what the derivation (packages/workspace/sessions/session-icon.ts)
   * actually produces.
   *
   * Four of the five: Busy, Needs you, Review and Idle. **Stale** (a session that is not
   * running) is deliberately absent — every route to it from here was tried and none is
   * reliable: `exit` typed at a background shell is swallowed, `Stop-Process` on your own
   * shell stops at a Confirm prompt, and a `term:dispose` did not surface as an exit either.
   * Rather than ship a step whose comment lies about what it does, the state is left to
   * packages/workspace/sessions/session-icon.test.ts, which covers both not-running lifecycles.
   */
  async sessions({ page, shot, nap, repo }) {
    const post = (m) => page.evaluate((x) => window.agentDeck.post(x), m);
    const clickCard = (id) =>
      page.evaluate((i) => {
        document.querySelector(`.session[data-sessionid="${i}"]`)?.click();
      }, id);
    const feed = (id, data) => post({ type: 'term:input', sessionId: id, data });
    // A session's PTY starts on its pane's FIRST real visibility (terminal-pane.tsx starts on
    // fitIfVisible so it launches at the right size), so a card that has never been selected
    // has no process and swallows input silently. Select, let the shell come up, then type.
    const selectAndRun = async (id, cmd) => {
      await clickCard(id);
      await nap(2500);
      await feed(id, cmd);
    };

    // Two more in the fixture repo, one in a plain (non-git) folder — the clean folder is the
    // only way to see Idle, since a settled session in a dirty repo IS Review by D15. It has
    // to be a small EMPTY dir: opening a folder scans its tree, and %TEMP% itself is tens of
    // thousands of entries.
    const clean = join(tmpdir(), 'conduit-visual-clean').replace(/\\/g, '/');
    mkdirSync(clean, { recursive: true });
    for (const path of [repo, repo, clean]) {
      await post({ type: 'openRepo', path, agentId: 'shell:pwsh' });
      await nap(3000);
    }
    // Read the ids off the RENDERED cards, not the broadcast: the rail groups and sorts, so
    // list position in `state.sessions` is not card position, and driving the wrong session
    // is silent (you just get the wrong picture).
    const cards = await page.evaluate(() => {
      const path = Object.fromEntries((window.__sessions || []).map((s) => [s.id, s.home]));
      return [...document.querySelectorAll('.session')].map((el) => ({
        id: el.dataset.sessionid,
        path: path[el.dataset.sessionid] ?? '',
      }));
    });
    const inFixture = cards
      .filter((c) => c.path.includes('conduit-visual-fixture'))
      .map((c) => c.id);
    const idle = cards.find((c) => c.path.includes('conduit-visual-clean'))?.id;
    const review = cards.find((c) => c.id !== idle && !inFixture.includes(c.id))?.id;
    const [needsYou, busy] = inFixture;
    if (!idle || !review || inFixture.length < 2) {
      throw new Error(`unexpected session set: ${JSON.stringify(cards)}`);
    }

    await clickCard(idle); // settles focused in a clean folder → Idle
    await nap(4000);

    await selectAndRun(review, 'git status --short\r'); // completedRun + a dirty repo → Review
    await nap(6000); // git status is not instant — settle BEFORE the focus moves away

    await selectAndRun(needsYou, 'git log --oneline -3\r'); // re-earn attention while unfocused
    await nap(400);
    await clickCard(busy);
    await nap(3000);

    await feed(busy, 'while ($true) { Get-Date; Start-Sleep -Milliseconds 150 }\r');
    await nap(2500);
    await shot('sessions');

    // Say what was actually achieved: a scene that silently produced three of the four
    // states would otherwise look identical to one that produced them all.
    const observed = await page.evaluate(() =>
      [...document.querySelectorAll('.session')].map(
        (el) => (el.getAttribute('aria-label') ?? '').split(', ')[1] ?? '?',
      ),
    );
    console.log(`  states on screen: ${observed.join(', ')}`);
    const statuses = await page.evaluate(() =>
      (window.__sessions || []).map((s) => `${s.status}${s.busy ? '/busy' : ''}`).join(' '),
    );
    console.log(`  host statuses: ${statuses}`);
  },

  async changes({ page, shot, nap }) {
    await showRightView(page, 'changes');
    await nap(1500);
    await shot('changes');
  },

  async editor({ open, shot, nap }) {
    await open('app.tsx');
    await nap(2000);
    await shot('editor');
  },

  async markdown({ open, shot, nap }) {
    await open('CHANGELOG.md');
    await nap(2000);
    await shot('markdown');
  },

  // Every construct the rendered page must draw; the parity baseline for markdown live editing.
  // The fixture is three screens tall, so the later constructs (alerts, table, math, mermaid)
  // get their own scenes, one per reference image.
  async 'md-edit-page'({ page, open, shot, nap }) {
    await shootAllConstructs({ page, open, shot, nap }, 'md-edit-page', 0);
  },
  async 'md-edit-page-mid'({ page, open, shot, nap }) {
    await shootAllConstructs({ page, open, shot, nap }, 'md-edit-page-mid', 0.45);
  },
  async 'md-edit-page-end'({ page, open, shot, nap }) {
    await shootAllConstructs({ page, open, shot, nap }, 'md-edit-page-end', 1);
  },

  async review({ page, shot, nap }) {
    await openReview(page);
    await page.locator('.review__head').first().waitFor({ state: 'visible', timeout: 20000 });
    await nap(4000);
    await shot('review');
  },

  async 'image-diff'({ page, shot, sessionId }) {
    const temp = mkdtempSync(join(tmpdir(), 'conduit-image-diff-shots-'));
    const root = join(temp, 'Design review');
    let fixtureSession;
    try {
      mkdirSync(root);
      const git = (...args) =>
        execFileSync(
          'git',
          [
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.test',
            '-c',
            'commit.gpgsign=false',
            ...args,
          ],
          { cwd: root },
        );
      const path = join(root, 'deployment.svg');
      const diagram = (changed) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="${changed ? 310 : 270}" height="160">
          <rect x="8" y="8" width="${changed ? 292 : 216}" height="136" rx="10" fill="#152235"/>
          <text x="22" y="35" font-family="sans-serif" font-size="14" font-weight="bold" fill="#f5f7fb">Deployment</text>
          <path d="M86 82h34${changed ? 'm62 0h30' : ''}" stroke="#899dbb" stroke-width="2"/>
          <g font-family="sans-serif" font-size="12" text-anchor="middle" fill="#f5f7fb">
            <rect x="22" y="63" width="64" height="38" rx="5" fill="#284365"/>
            <text x="54" y="86">Build</text>
            <rect x="120" y="63" width="62" height="38" rx="5" fill="${changed ? '#366c62' : '#284365'}"/>
            <text x="151" y="86">${changed ? 'Verify' : 'Ship'}</text>
            ${changed ? '<rect x="212" y="63" width="76" height="38" rx="5" fill="#3f5687"/><text x="250" y="86">Ship</text>' : ''}
          </g>
        </svg>`;
      git('init', '-qb', 'main');
      writeFileSync(path, diagram(false));
      git('add', '--', 'deployment.svg');
      git('commit', '-qm', 'Original deployment diagram');
      writeFileSync(path, diagram(true));
      fixtureSession = await openSession(page, { path: root });
      await openReview(page);
      const diff = page.locator('.review .rcard[data-path="deployment.svg"] .imgdiff');
      let baseline;
      for (const [label, id] of [
        ['Side by side', 'image-diff'],
        ['Swipe', 'image-diff-swipe'],
        ['Onion', 'image-diff-onion'],
        ['A/B', 'image-diff-ab'],
      ]) {
        await diff.getByRole('radio', { name: label, exact: true }).click();
        if (label === 'Swipe') {
          const divider = await diff
            .getByRole('slider', { name: 'Swipe divider position' })
            .boundingBox();
          const stage = await diff.locator('.imgdiff__stage').boundingBox();
          assert(divider && stage, 'Swipe divider and stage must be visible');
          const y = divider.y + divider.height / 2;
          await page.mouse.move(divider.x + divider.width / 2, y);
          await page.mouse.down();
          await page.mouse.move(stage.x + stage.width * 0.375, y, { steps: 4 });
          await page.mouse.up();
        }
        if (label === 'A/B')
          await diff.getByRole('button', { name: 'Changed', exact: true }).click();
        await diff.locator('.imgstage__img--ready:visible').first().waitFor();
        const box = await diff.evaluate((el) => ({
          height: el.getBoundingClientRect().height,
          scroll: el.closest('.review__scroll')?.scrollTop,
        }));
        baseline ??= box;
        assert(
          box.height === baseline.height && box.scroll === baseline.scroll,
          `${label} moved the Review card: ${JSON.stringify({ baseline, box })}`,
        );
        await shot(id);
      }
    } finally {
      if (fixtureSession) {
        await page.evaluate((id) => window.agentDeck.post({ type: 'kill', id }), fixtureSession);
        await page.waitForFunction(
          (id) => (window.__sessions ?? []).every((session) => session.id !== id),
          fixtureSession,
        );
      }
      if (sessionId) {
        await page
          .locator(
            `[data-agent-tree] .session[data-sessionid="${sessionId}"] [data-agent-action="select"]`,
          )
          .click();
      }
      rmSync(temp, { recursive: true, force: true });
    }
  },

  /**
   * Review scoped to a COMMIT. It is a different screen from the working-tree one, not a
   * variation: the header grows the narrative line (the commit subject — decision D17) and the
   * Stage all button disappears, because there is nothing in a commit to stage.
   * Driven through the real source control in the Review header, so the shot proves the actual
   * path.
   */
  async 'review-commit'({ click, page, shot, nap }) {
    await openReview(page);
    await page.locator('.review__head').first().waitFor({ state: 'visible', timeout: 20000 });
    await nap(4000);
    await click('.review__source');
    const lastCommit = page.locator('.commit-picker__row', { hasText: 'Last commit' });
    await lastCommit.waitFor({ state: 'visible', timeout: 10000 });
    await shot('review-source-picker');
    await lastCommit.click();
    await nap(4000);
    await shot('review-commit');
  },

  async history({ page, shot, nap }) {
    await openHistory(page);
    await nap(4000);
    await shot('history');
  },

  // Every state a divider draws itself in, on the side panel's edge.
  async dividers({ page, dismiss, shot, nap }) {
    await dismiss();
    const separator = page.getByRole('separator', { name: 'Resize the side panel' });
    const box = await separator.boundingBox();
    assert(box, 'the side panel has no divider');
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await shot('dividers-rest');
    await page.mouse.move(at.x, at.y);
    await nap(600);
    await shot('dividers-near');
    await page.mouse.down();
    await page.mouse.move(at.x - 60, at.y, { steps: 6 });
    await nap(600);
    await shot('dividers-held');
    await page.mouse.move(at.x - 600, at.y, { steps: 6 });
    await nap(600);
    await shot('dividers-limit');
    await page.mouse.move(at.x + 500, at.y, { steps: 6 });
    await nap(600);
    await shot('dividers-closing');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.mouse.move(0, 0);
    await separator.press('ArrowLeft');
    await nap(600);
    await shot('dividers-focused');
    await separator.press('ArrowRight');
  },

  // Overlay scenes dismiss whatever the previous scene left open first: `click` here is a
  // synthetic .click(), which fires no mousedown, so a context menu or modal backdrop never
  // sees the outside-click that would close it and ends up stacked in the next shot.
  async settings({ page, click, clickText, dismiss, shot, nap }) {
    await dismiss();
    await click('.footbtn');
    await nap(1500);
    await shot('settings-general');
    await clickText('.settings__navitem', 'Appearance');
    await nap(1500);
    await shot('settings-appearance');
    // Sixteen controls in six sections do not fit any window, so the tail of the taxonomy
    // (Editor & code, Explorer, Session cards) is only evidenced by scrolling to it.
    await page.evaluate(() => {
      const pane = document.querySelector('.settings__pane');
      if (pane) pane.scrollTop = pane.scrollHeight;
    });
    await nap(800);
    await shot('settings-appearance-end');
    await clickText('.settings__navitem', 'MCP');
    await nap(1500);
    await shot('settings-mcp');
    await clickText('.settings__navitem', 'About');
    await nap(1000);
    await shot('settings-about');
    await clickText('.settings__navitem', 'Release notes');
    await nap(1500);
    await shot('settings-release-notes');
  },

  // The app over each background: the scene, or its still picture where there is no GPU.
  async 'background-mist'(ctx) {
    await captureBackground(ctx, 'mist', 'Mist on the ridges');
  },
  async 'background-dunes'(ctx) {
    await captureBackground(ctx, 'dunes', 'Night dunes');
  },
  async 'background-star-trails'(ctx) {
    await captureBackground(ctx, 'star-trails', 'Star trails');
  },
  async 'background-paper'(ctx) {
    await captureBackground(ctx, 'paper', 'Paper lantern');
  },

  // Real presses: a list opens where its control was pressed, and only for a control that was.
  async dropdowns({ page, clickText, dismiss, shot }) {
    const opened = async () => {
      await page.locator('.popover').first().waitFor();
      await motionAtRest(page, 'a list');
    };
    await dismiss();
    await openAccountSettings(page);
    await clickText('.settings__navitem', 'Appearance');
    await motionAtRest(page, 'Appearance');
    const fields = page.locator('.settings__pane .selectfield');
    await fields.first().click();
    await opened();
    await shot('dropdown-field-down');
    await page.keyboard.press('Escape');
    const last = fields.last();
    await last.evaluate((element) => {
      element.style.position = 'fixed';
      element.style.bottom = '20px';
    });
    await last.click();
    await opened();
    await shot('dropdown-field-up');
    await page.keyboard.press('Escape');
    await last.evaluate((element) => element.removeAttribute('style'));
    await page.keyboard.press('Escape');
    await settingsGone(page);
    await motionAtRest(page, 'the workbench');
    await page.locator('.viewmenu__trigger:visible').first().click();
    await opened();
    await shot('dropdown-more-menu');
    await page.keyboard.press('Escape');
  },

  async 'new-session'({ click, dismiss, shot, nap }) {
    await dismiss();
    await click('button[aria-label="New agent"]');
    await nap(1500);
    await shot('new-session');
  },

  async 'terminal-unsent'({ app, page, shot, dismiss, sessionId }) {
    await dismiss();
    // What the pane is told when keys may not have reached the machine.
    await evaluateMain(
      app,
      ({ BrowserWindow }, message) =>
        BrowserWindow.getAllWindows()[0].webContents.send('to-webview', message),
      { type: 'term:control', sessionId, event: { t: 'unsent', data: 'git commit -m "wip"\r' } },
    );
    const notice = page.locator('.terminal-unsent:visible');
    await notice.getByRole('button', { name: 'Show', exact: true }).click();
    await shot('terminal-unsent');
    await notice.getByRole('button', { name: 'Discard', exact: true }).click();
  },

  async 'session-menu'({ rightClick, dismiss, shot, nap }) {
    await dismiss();
    await rightClick('.session');
    await nap(1200);
    await shot('session-menu');
  },

  async palette({ click, type, shot, nap }) {
    await click('.omnibar');
    await nap(600);
    await type('review');
    await nap(1200);
    await shot('palette');
  },

  async 'search-signs'({ page, dismiss, shot }) {
    await openSearch(page, dismiss, '');
    await page.locator('.palette__sign').first().waitFor();
    await motionAtRest(page, 'the search');
    await shot('search-signs');
  },

  async 'search-text'({ page, dismiss, shot, repo }) {
    await openFixture(page, repo);
    await openSearch(page, dismiss, '#sidebar');
    await page
      .locator('.palette__list .palette__title', { hasText: 'aside className' })
      .waitFor({ timeout: 15_000 });
    await motionAtRest(page, 'the search');
    await shot('search-text');
  },

  async 'search-terminals'({ page, dismiss, shot, repo }) {
    const id = await openFixture(page, repo);
    await waitForShellPrompt(page, id);
    await typeLine(page, id, 'cat NOTES.md README.md');
    await openSearch(page, dismiss, '$review');
    await page
      .locator('.palette__list .palette__title', { hasText: 'review pane density' })
      .waitFor({ timeout: 15_000 });
    await motionAtRest(page, 'the search');
    await shot('search-terminals');
  },

  /**
   * The session rows of the omni-search, which is the ONLY way between sessions once the
   * Sessions panel is hidden. Runs the `sessions` scene first so the rows are backed by real
   * PTYs in real states rather than a fixture, then opens the bar on an empty query — which
   * is what lists every session. The last card `sessions` selects is the busy one, so the
   * shot also covers a row that is both Busy and the one you are already in.
   */
  async 'palette-sessions'(ctx) {
    await SCENES.sessions(ctx);
    await ctx.click('.omnibar');
    await ctx.nap(1200);
    await ctx.shot('palette-sessions');
    const rows = await ctx.page.evaluate(() =>
      [...document.querySelectorAll('.palette__row')].map(
        (el) =>
          `${el.querySelector('.palette__title')?.textContent ?? '?'} [${
            el.querySelector('.palette__icon [role="img"]')?.getAttribute('aria-label') ?? '-'
          }]${el.classList.contains('palette__row--current') ? ' CURRENT' : ''}`,
      ),
    );
    console.log(`  palette rows: ${rows.join(' | ')}`);

    // The case the two modifiers exist to survive: the keyboard cursor parked ON the
    // current session. Hovering is how you move the cursor without keyboard focus, which a
    // hidden window never has.
    await ctx.page.evaluate(() => {
      document
        .querySelector('.palette__row--current')
        ?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    await ctx.nap(500);
    await ctx.shot('palette-sessions-cursor-on-current');
  },

  /**
   * The Changes tab's All repos view with two repos: the fixture repo as home plus an attached
   * repo, each under its own head with its tag and branch chip (docs/specs/archive/2026-09-23-mf-changes.md
   * §2.2, §11 — the tag contrast is checked by eye on this frame). Opens its own session, so it
   * runs last.
   */
  async 'changes-repos'({ page, shot, nap, repo }) {
    const att = mkdtempSync(join(tmpdir(), 'conduit-visual-attached-'));
    const git = (...a) => execFileSync('git', a, { cwd: att, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'visual@conduit.test');
    git('config', 'user.name', 'visual');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(att, 'Dockerfile'), 'FROM node:22\n');
    writeFileSync(join(att, 'lint.sh'), 'npx biome check .\n');
    git('add', '.');
    git('commit', '-qm', 'seed');
    writeFileSync(join(att, 'Dockerfile'), 'FROM node:24\nRUN npm ci\n');
    git('add', 'Dockerfile');
    writeFileSync(join(att, 'lint.sh'), 'npx biome check --error-on-warnings .\n');
    try {
      await page.evaluate(
        ({ p, r }) =>
          window.agentDeck.post({ type: 'openRepo', path: p, agentId: 'shell:pwsh', roots: [r] }),
        { p: repo, r: att.replace(/\\/g, '/') },
      );
      await page.waitForFunction(
        () => (window.__sessions || []).some((s) => (s.repos?.length ?? 0) >= 2),
        null,
        { timeout: 25_000 },
      );
      await openChangesTab(page);
      await page.waitForFunction(() => document.querySelectorAll('.repo-head').length >= 2, null, {
        timeout: 20_000,
      });
      await nap(2500);
      await shot('changes-repos');
      await showRightView(page, 'files');
      await nap(1000);
      await shot('files-attached');
    } finally {
      try {
        rmSync(att, { recursive: true, force: true });
      } catch {
        // The app can still hold a watch handle on it; the OS temp dir reclaims it.
      }
    }
  },
};

// ── driver ───────────────────────────────────────────────────────────────────

/** Pre-seed a profile so the very first paint is already on the requested theme. */
function seedProfile(theme, suppressReleaseNotes = false) {
  const dir = profileDir('shots');
  if (theme || suppressReleaseNotes) {
    const lastSeenVersion = suppressReleaseNotes
      ? JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version
      : undefined;
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        settings: { theme: theme || undefined, restoreSessions: false, lastSeenVersion },
      }),
    );
  }
  return dir;
}

/** The session made for every scene starts a PowerShell, so on Linux it is not there. */
async function openFixture(page, repo) {
  const open = await page.evaluate(
    (home) => window.__sessions.find((session) => session.home === home)?.id,
    repo,
  );
  return open ?? openSession(page, { path: repo });
}

async function openSearch(page, dismiss, words) {
  await dismiss();
  const input = page.locator('.palette__input');
  // An earlier scene's words go first, and its bar with them.
  for (let i = 0; i < 2 && (await input.count()); i++) await input.press('Escape');
  await page.locator('.topbar .omnibar').click();
  await input.waitFor();
  await input.pressSequentially(words);
}

async function runTheme(theme, sceneNames, repo) {
  const label = theme || 'default';
  const dest = join(outDir, label);
  mkdirSync(dest, { recursive: true });

  const libraryScenes = sceneNames.some(isLibraryScene);
  const userDataDir = seedProfile(theme, sceneNames.includes('image-diff') || libraryScenes);
  // The Library refuses sources in userData, so the warning scene needs a separate home.
  const libraryHome = libraryScenes
    ? mkdtempSync(join(tmpdir(), 'conduit-library-shots-'))
    : undefined;
  const home = isolatedHome(userDataDir);
  // The MCP tab reads the agent CLIs' configs: an isolated home keeps them off the real files.
  const { app, page, cleanup } = await launchApp({
    env: {
      CONDUIT_E2E: '1',
      ...home.env,
      ...(libraryHome ? { HOME: libraryHome, USERPROFILE: libraryHome } : {}),
    },
    userDataDir,
    openFolder: repo !== undefined && checkoutFolder(),
  });

  let shots = 0;
  const shot = async (name) => {
    const file = join(dest, `${name}.png`);
    if (isLibraryScene(name)) {
      const png = await captureHiddenWindow(app);
      assert(png, `Hidden window did not render ${name}`);
      writeFileSync(file, Buffer.from(png, 'base64'));
    } else {
      await page.screenshot({ path: file });
    }
    shots++;
    console.log(`  ${label}/${name}.png`);
  };
  const click = (sel) =>
    page.evaluate((s) => {
      document.querySelector(s)?.click();
    }, sel);
  const clickText = (sel, t) =>
    page.evaluate(
      ({ s, t: text }) => {
        [...document.querySelectorAll(s)].find((e) => e.textContent.includes(text))?.click();
      },
      { s: sel, t },
    );
  const rightClick = (sel) =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return;
      const b = el.getBoundingClientRect();
      el.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: b.left + Math.min(60, b.width / 2),
          clientY: b.top + Math.min(14, b.height / 2),
        }),
      );
    }, sel);
  const type = (t) => page.keyboard.type(t, { delay: 25 });
  const key = (k) => page.keyboard.press(k);
  // Close any overlay the previous scene left up. Escape does NOT work here — a hidden
  // window never takes keyboard focus, so page.keyboard goes nowhere — hence a click on
  // each modal's own backdrop, plus a bare mousedown for the context menu, whose
  // dismissal is an outside-click listener.
  const dismiss = async () => {
    await page.evaluate(() => {
      document.querySelector('.settings-page__back')?.click();
      for (const el of document.querySelectorAll('.modal__backdrop')) el.click();
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    await sleep(500);
  };
  const open = async (query) => {
    await click('.omnibar');
    await sleep(600);
    await type(query);
    await sleep(1400);
    await key('Enter');
    await sleep(2500);
  };
  let sessionId = null;
  const term = async (data) => {
    await page.evaluate(
      ({ s, d }) => window.agentDeck.post({ type: 'term:input', sessionId: s, data: d }),
      {
        s: sessionId,
        d: data,
      },
    );
  };

  try {
    await evaluateMain(
      app,
      (electron, s) => electron.BrowserWindow.getAllWindows()[0].setContentSize(s.w, s.h),
      { w: width, h: height },
    );
    await page.evaluate(() => {
      window.__sessions = [];
      window.__projects = [];
      window.agentDeck.subscribe((m) => {
        if (m.type === 'state') {
          window.__sessions = m.sessions || [];
          window.__projects = m.projects || [];
        }
      });
      window.agentDeck.post({ type: 'ready' });
    });
    await sleep(1200);

    if (sceneNames.includes('empty')) {
      // Capture the empty state before anything is opened, then continue.
      await page.evaluate(() => {
        for (const s of window.__sessions || []) window.agentDeck.post({ type: 'kill', id: s.id });
      });
      await sleep(2000);
      await shot('empty');
    }

    const rest = sceneNames.filter((n) => n !== 'empty');
    if (repo !== undefined && rest.length) {
      await page.evaluate(
        (p) => window.agentDeck.post({ type: 'openRepo', path: p, agentId: 'shell:pwsh' }),
        repo,
      );
      await page.locator('.termpane').first().waitFor({ state: 'attached', timeout: 25_000 });
      await sleep(4000);
      sessionId = await page.evaluate(() => (window.__sessions || []).slice(-1)[0]?.id);
      // One project holding the first session, so every shot shows the grouped rail with
      // Standalone below it rather than a single Standalone group.
      await page.evaluate(() =>
        window.agentDeck.post({ type: 'project:create', name: 'conduit', requestId: Date.now() }),
      );
      const projectId = await page
        .waitForFunction(
          () => (window.__projects || []).find((p) => p.name === 'conduit')?.id || null,
          null,
          { timeout: 10_000 },
        )
        .then((h) => h.jsonValue());
      await page.evaluate(
        ({ sid, pid }) =>
          window.agentDeck.post({
            type: 'session:setProject',
            confirmedGains: [],
            sessionId: sid,
            projectId: pid,
          }),
        { sid: sessionId, pid: projectId },
      );
      await sleep(500);
    }

    for (const name of rest) {
      const previousShots = shots;
      await SCENES[name]({
        page,
        app,
        shot,
        click,
        clickText,
        rightClick,
        dismiss,
        type,
        key,
        open,
        term,
        nap: sleep,
        sleep,
        repo,
        sessionId,
        libraryHome,
      });
      assert(shots > previousShots, `Scene produced no screenshots: ${name}`);
    }
  } finally {
    await closeApp(app, page).catch(() => {});
    await cleanup();
    if (libraryHome) rmSync(libraryHome, { recursive: true, force: true });
  }
}

function setHiddenSceneSize(app) {
  return evaluateMain(
    app,
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window.isVisible()) throw new Error('Visual verification requires a hidden window');
      window.setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

async function writeHiddenScene({ app, page, dest, theme, name }) {
  const path = join(dest, `${name}.png`);
  if (argv.includes('--skip-existing') && existsSync(path)) return;
  await waitForOpenAnimations(page);
  const png = await captureHiddenWindow(app);
  assert(png, `hidden window returned no pixels for ${name}`);
  writeFileSync(path, Buffer.from(png, 'base64'));
  console.log(`  ${theme}/${name}.png`);
}

// ── main ─────────────────────────────────────────────────────────────────────

const macApp = await import('./mac-app-scenes.mjs');
const loadingScenes = LOADING_SCENES.filter((name) => wanted.includes(name));
const otherScenes = wanted.filter(
  (name) => !macAppScenes.includes(name) && !loadingScenes.includes(name),
);
const scenes =
  macAppScenes.length + loadingScenes.length && !otherScenes.length
    ? []
    : process.platform === 'linux' &&
        otherScenes.length &&
        otherScenes.every((name) => isLibraryScene(name) && Object.hasOwn(SCENES, name))
      ? otherScenes
      : selectScenes(otherScenes, process.platform, ['empty', ...Object.keys(SCENES)]);
const [{ isolatedHome }, harness] = await Promise.all([
  import('../helpers/conduit-mcp-helpers.mjs'),
  import('../harness.mjs'),
]);
const {
  assert,
  captureHiddenWindow,
  checkoutFolder,
  closeApp,
  finishScenario,
  launchApp,
  motionAtRest,
  openChangesTab,
  openHistory,
  openReview,
  openSession,
  openAccountSettings,
  profileDir,
  REPO,
  runCommand,
  settingsGone,
  showRightView,
  typeLine,
  waitForShellPrompt,
} = harness;

const themes = themeArg === 'all' ? THEMES : themeArg ? [themeArg] : [''];

console.log(
  `[shoot] ${scenes.length + macAppScenes.length + loadingScenes.length} scene(s) × ${themes.length} theme(s) → ${outDir}`,
);
for (const theme of macAppScenes.length ? themes : []) {
  const dest = join(outDir, theme || 'default');
  mkdirSync(dest, { recursive: true });
  const captured = new Set();
  await macApp.runMacAppScenes({
    theme,
    scenes: macAppScenes,
    prepare: ({ app }) => setHiddenSceneSize(app),
    capture: async (name, launched) => {
      await writeHiddenScene({ ...launched, dest, theme, name });
      captured.add(name);
    },
  });
  assert(
    macAppScenes.every((name) => captured.has(name)),
    'A selected scene was not reached',
  );
}
if (loadingScenes.length) {
  const { runLoadingScenes } = await import('./loading-scenes.mjs');
  for (const theme of themes) {
    const dest = join(outDir, theme || 'default');
    mkdirSync(dest, { recursive: true });
    await runLoadingScenes({
      theme,
      scenes: loadingScenes,
      prepare: ({ app }) => setHiddenSceneSize(app),
      // Not the window's own picture: these move for as long as they are up.
      capture: async (name, page) => {
        await page.screenshot({ path: join(dest, `${name}.png`), scale: 'css' });
        console.log(`  ${theme || 'default'}/${name}.png`);
      },
    });
  }
}
if (scenes.length) {
  const repo = scenes.every(
    (scene) => scene === 'sidebar-session-tree' || scene === 'image-diff' || isLibraryScene(scene),
  )
    ? undefined
    : ensureFixtureRepo();
  if (repo !== undefined) console.log(`[shoot] fixture: ${repo}`);
  for (const theme of themes) await runTheme(theme, scenes, repo);
}
console.log('[shoot] done');
if (macAppScenes.length || loadingScenes.length || scenes.some(isLibraryScene))
  await finishScenario(0);
