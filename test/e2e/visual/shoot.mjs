/**
 * Visual verification harness — drives the REAL built app and captures what a user would see.
 *
 *   node test/e2e/visual/shoot.mjs                       # every scene, current default theme
 *   node test/e2e/visual/shoot.mjs --theme=neon review   # one scene, one theme
 *   node test/e2e/visual/shoot.mjs --theme=all workspace review
 *   node test/e2e/visual/shoot.mjs --theme=all --size=1440x900 links-all
 *   node test/e2e/visual/shoot.mjs --theme=all           # on a Mac: the mac-* and update-* scenes
 *   node test/e2e/visual/shoot.mjs --out=C:/tmp/shots --size=1320x820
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
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateMain } from '../main-process-patch.mjs';
import { EXIT_NOT_RUN } from '../platform.mjs';
import { ensureFixtureRepo, setArchProposal } from './fixture-repo.mjs';
import { selectMacAppScenes, selectScenes } from './shoot-selection.mjs';

// Some imported scenarios use launchApp's inherited environment.
process.env.CONDUIT_E2E = '1';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const THEMES = ['aero', 'aero-dark', 'neon'];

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

async function captureLibrary(ctx, scene) {
  const { page, app, shot, libraryHome } = ctx;
  const viewAs = scene === 'settings-library-view-as';
  await seedLibraryScene(ctx, viewAs);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  if (!(await settings.isVisible())) await page.locator('.footbtn[title^="Settings"]').click();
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
    await button('Choose who reads it in MCP › Roles ›').click();
    const drawer = settings.getByRole('complementary', { name: 'Worker', exact: true });
    if (!(await drawer.isVisible())) await settings.getByRole('row', { name: /^Worker/ }).click();
    await drawer.getByRole('checkbox', { name: 'Design refs' }).check();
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
const SCENES = {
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
   * PTY driven into its state, so the shot shows what the derivation (src/session-icon.ts)
   * actually produces.
   *
   * Four of the five: Busy, Needs you, Review and Idle. **Stale** (a session that is not
   * running) is deliberately absent — every route to it from here was tried and none is
   * reliable: `exit` typed at a background shell is swallowed, `Stop-Process` on your own
   * shell stops at a Confirm prompt, and a `term:dispose` did not surface as an exit either.
   * Rather than ship a step whose comment lies about what it does, the state is left to
   * test/unit/session-icon.test.ts, which covers both not-running lifecycles.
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
        await diff.getByRole('button', { name: label, exact: true }).click();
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

  /**
   * The board, the board with a pending agent proposal on it, and the Pipeline panel —
   * where the WIP limits are edited, so the number on the column header has a home in the
   * app and not only in a hand-written file.
   *
   * Both of 8e's additions need real state on disk, so this scene writes it and takes it
   * away again: `.conduit/pipeline.json` carries the WIP limits (2/3 Planning, 2/2
   * Building — the frames' own numbers), and `.conduit/board.proposed.json` is a genuine
   * proposal the host's watcher picks up, which is the only thing the Agent proposed flag
   * derives from. They are removed in the `finally` so the shared fixture repo goes back
   * to the state every other scene and lane expects.
   *
   * Card c5 carries a ticket and two linked sessions, one running (pwsh) and one stopped (a
   * scene-local custom launcher labelled claude that exits at once; not a shell, so it stays).
   */
  async board({ click, page, shot, nap, repo }) {
    const artifact = (name) => join(repo, '.conduit', name);
    const envelope = (kind, data) =>
      JSON.stringify({ conduit: 1, kind, updatedAt: Date.now(), data }, null, 2);
    const boardBytes = readFileSync(artifact('board.json'));
    const linked = [];
    let launcherId = null;
    const openLinked = async (agentId) => {
      const before = await page.evaluate(() => (window.__sessions || []).map((s) => s.id));
      await page.evaluate(
        (a) => window.agentDeck.post({ type: 'openRepo', path: a.p, agentId: a.id, cardId: 'c5' }),
        { p: repo, id: agentId },
      );
      const id = await page
        .waitForFunction(
          (ids) => (window.__sessions || []).find((x) => !ids.includes(x.id))?.id || null,
          before,
          { timeout: 20_000 },
        )
        .then((h) => h.jsonValue());
      linked.push(id);
      return id;
    };
    const rename = (id, name) =>
      page.evaluate((a) => window.agentDeck.post({ type: 'rename', id: a.id, name: a.name }), {
        id,
        name,
      });

    writeFileSync(
      artifact('pipeline.json'),
      envelope('pipeline', { version: 1, transitions: {}, wip: { planning: 3, building: 2 } }),
    );
    try {
      const withTicket = JSON.parse(boardBytes.toString('utf8'));
      withTicket.data.cards = withTicket.data.cards.map((c) =>
        c.id === 'c5'
          ? { ...c, ticket: { key: 'CON-112', source: 'Jira', status: 'In progress' } }
          : c,
      );
      writeFileSync(artifact('board.json'), JSON.stringify(withTicket, null, 2));
      // The launch itself opens a session on the app's own checkout; the scene's is the repo's.
      const first = await page.evaluate((r) => {
        const fold = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        return (window.__sessions || []).find((x) => fold(x.home) === fold(r) && !x.cardId)?.id;
      }, repo);
      if (!first) throw new Error(`board scene: no unlinked session on the fixture repo ${repo}`);
      await rename(await openLinked('shell:pwsh'), 'pipeline bump');
      const requestId = Date.now();
      await page.evaluate((r) => {
        window.__launcherAdded = null;
        window.agentDeck.subscribe((m) => {
          if (m.type === 'launcher:added' && m.requestId === r) window.__launcherAdded = m;
        });
        window.agentDeck.post({
          type: 'launcher:addCustom',
          requestId: r,
          commandLine: 'cmd.exe /c exit',
          label: 'claude',
        });
      }, requestId);
      const added = await page
        .waitForFunction(() => window.__launcherAdded, null, { timeout: 10_000 })
        .then((h) => h.jsonValue());
      if (!added.id) throw new Error(`launcher:addCustom failed: ${added.error}`);
      launcherId = added.id;
      const stopped = await openLinked(launcherId);
      await page.waitForFunction(
        (id) => (window.__sessions || []).find((x) => x.id === id)?.status === 'exited',
        stopped,
        { timeout: 20_000 },
      );
      await rename(stopped, 'gateway logs');
      await click(`.session[data-sessionid="${first}"]`);
      await nap(800);
      await runCommand(page, 'Open feature board');
      await nap(2500);
      await shot('board');

      // What an overnight agent would leave behind: two cards reworded and one new card
      // proposed into Planning. The flag is derived from the diff, never hand-set.
      const board = JSON.parse(readFileSync(artifact('board.json'), 'utf8'));
      const cards = board.data.cards.map((c) =>
        c.id === 'c2' || c.id === 'c7'
          ? { ...c, notes: `${c.notes.replace(/\.$/, '')}, including Paper.` }
          : c,
      );
      cards.push({
        id: 'c11',
        title: 'Level-of-detail on the canvas',
        notes: 'Drop ports, then subtitles, past the node threshold.',
        stage: 'planning',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      writeFileSync(artifact('board.proposed.json'), envelope('board', { version: 1, cards }));
      await nap(2500); // the host watcher debounces before it pushes the proposal
      await shot('board-proposed');

      await click('.board__act');
      await nap(1200);
      await shot('board-pipeline');
      // The overlay closes on mousedown, which a synthetic .click() never fires — leave it
      // up and the next scene shoots through it.
      await page.evaluate(() => {
        document
          .querySelector('.pipeoverlay')
          ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      await nap(600);
    } finally {
      rmSync(artifact('pipeline.json'), { force: true });
      rmSync(artifact('board.proposed.json'), { force: true });
      writeFileSync(artifact('board.json'), boardBytes);
      await page.evaluate(
        (a) => {
          for (const id of a.ids) window.agentDeck.post({ type: 'kill', id });
          if (a.launcherId) {
            window.agentDeck.post({ type: 'launcher:removeCustom', id: a.launcherId });
          }
        },
        { ids: linked, launcherId },
      );
      await nap(800);
    }
  },

  async canvas({ toCanvas, shot }) {
    await toCanvas(false);
    await shot('canvas');
  },

  /**
   * The canvas with a real pending proposal, and the same proposal opened as an editable draft.
   * 8f's dashed "Plan View" card is this state — there is no separate "agent-proposed node" flag
   * in the model, so the only honest way to show one is to put a proposal on disk and review it.
   */
  async 'canvas-review'({ toCanvas, click, shot, nap }) {
    await toCanvas(true);
    await shot('canvas-proposal');
    await click('.proposal__accept'); // "Review changes" — opens the draft, applies nothing
    await nap(3000);
    await shot('canvas-review');
    setArchProposal(false);
  },

  /**
   * The level-of-detail ladder, proven against a real graph rather than asserted. Each rung is
   * pinned through the budget chip's own switch, so what the chip says and what the cards render
   * come from the same state.
   */
  async 'canvas-lod'({ toCanvas, page, shot, nap }) {
    await toCanvas(false);
    for (const [i, name] of ['full', 'pins-only', 'no-subtitles', 'chips'].entries()) {
      await page.evaluate(() => {
        document.querySelector('.archlod')?.click();
      });
      await nap(600);
      // Row 0 is Auto; the four levels follow in DETAIL_LEVELS order.
      await page.evaluate((n) => {
        document.querySelectorAll('.ctxmenu__item')[n]?.click();
      }, i + 1);
      await nap(1200);
      await shot(`canvas-lod-${name}`);
    }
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

  async 'new-session'({ click, dismiss, shot, nap }) {
    await dismiss();
    await click('button[aria-label="New agent"]');
    await nap(1500);
    await shot('new-session');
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
            el.querySelector('.palette__badge')?.textContent ?? '-'
          }]${el.querySelector('.palette__current') ? ' CURRENT' : ''}`,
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
    openFolder: repo !== undefined,
    // Captures are compared with the design references, which show the default background.
    defaultBackground: true,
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
  // Open the canvas with (or without) a pending proposal on disk. A scene that runs after another
  // canvas scene leaves it first, so the canvas mounts afresh; requestArchitecture then re-reads
  // both the doc and the proposal through the real host path.
  const toCanvas = async (withProposal) => {
    setArchProposal(withProposal);
    await runCommand(page, 'Open editor');
    await sleep(600);
    await runCommand(page, 'Open architecture canvas');
    await sleep(3000);
    await page.evaluate(
      (p) => window.agentDeck.post({ type: 'requestArchitecture', path: p }),
      repo,
    );
    await sleep(2500);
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
        toCanvas,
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

function openVisualMachine(host, peer, target) {
  return host.call('link.sshAdd', {
    ssh: {
      target,
      node: process.execPath,
      mainJs: join(REPO, 'out', 'server', 'main.js'),
      userData: peer.userData,
    },
  });
}

async function captureSidebarSections(page, host, visual, profile) {
  const path = join(profile, 'workspace');
  mkdirSync(path, { recursive: true });
  const { id: projectId } = await host.call('projects.create', { name: 'Shared work' });
  const sessionId = await openSession(page, { path, projectId });
  const renamed = await host.call('sessions.mutate', {
    sessionId,
    mutation: { op: 'rename', name: 'Draft review' },
  });
  assert(renamed.ok, 'could not name the sidebar fixture session');
  const sidebar = page.locator('aside.sidebar');
  await sidebar.getByText('Draft review', { exact: true }).waitFor({ state: 'visible' });
  const peers = [];
  try {
    for (const [target, name] of [
      ['studio', 'Studio PC'],
      ['archive', 'Archive workstation'],
    ]) {
      const peer = await startServer(`links-sidebar-${target}`);
      peers.push(peer);
      const added = await openVisualMachine(host, peer, target);
      assert(added?.ok, `could not add ${name} to the sidebar fixture`);
      await host.call('machines.rename', { machineId: added.machineId, name });
      await sidebar.getByRole('treeitem', { name: `${name}, connected`, exact: true }).waitFor();
    }
    const captureSections = async (anchor, name) => {
      const rules = await anchor.evaluate((element) =>
        [...element.querySelectorAll(':scope > .sidebar__section-start')].map((section) => {
          const next = getComputedStyle(section);
          const previous = getComputedStyle(section.previousElementSibling);
          return [
            next.borderBlockStartWidth,
            next.borderBlockStartStyle,
            next.borderBlockStartColor,
            previous.borderBlockEndWidth,
          ];
        }),
      );
      assert(
        rules.length === 3 &&
          rules.every(
            ([width, style, color, previousWidth]) =>
              width === '1px' &&
              style === 'solid' &&
              color === rules[0][2] &&
              previousWidth === '0px',
          ),
        `sidebar dividers must have one shared style: ${JSON.stringify(rules)}`,
      );
      await visual(page, anchor, name);
    };
    await captureSections(sidebar, 'sidebar-sections');
    await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('region', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
    await settings.getByRole('button', { name: 'Compact', exact: true }).click();
    await settings.locator('.settings-page__back').click();
    await captureSections(
      page.locator('html[data-density="compact"] aside.sidebar'),
      'sidebar-sections-compact',
    );
  } finally {
    for (const peer of peers) await peer.stop();
  }
}

async function captureMachine(page, host, visual, sshFault) {
  const peer = await startServer('links-visual-machine');
  try {
    const name = 'Studio PC';
    await peer.c2.call('serverSettings.patch', { patch: { networkSelfName: name } });
    const added = await openVisualMachine(host, peer, 'fake');
    assert(added?.ok, `could not add the local SSH fixture: ${JSON.stringify(added)}`);
    await host.call('machines.rename', { machineId: added.machineId, name });
    const links = page.getByRole('region', { name: 'Links', exact: true });
    const row = links.getByRole('treeitem', { name: `${name}, connected`, exact: true });
    await visual(page, row, 'NX2_0_3-panel-machine-and-person');
    await row.click({ button: 'right' });
    const menu = page.getByRole('menu');
    await visual(page, menu, 'machine-row-menu');
    await page.keyboard.press('Escape');
    await row.click();
    const machine = page.locator('.link-page');
    await visual(
      page,
      machine.getByRole('heading', { name, exact: true }),
      'NX2_1_7-machine-online',
    );
    await visual(page, machine.getByRole('switch', { name: 'Mute alerts' }), 'machine-mute');
    await machine.getByRole('button', { name: 'Permissions', exact: true }).waitFor();
    assert(
      (await machine.getByRole('switch', { name: /message|watch|type into/i }).count()) === 0,
      'The machine page contains a permissions switch',
    );

    const remoteAgent = await startAgent(peer);
    peer.c2.notify('term.input', {
      sessionId: remoteAgent.sessionId,
      generation: remoteAgent.generation,
      data: `call request_input ${JSON.stringify({ kind: 'confirm', title: 'Ship the draft?', wait_s: 60 })}\r`,
    });
    await visual(
      page,
      machine.getByRole('button', { name: '1 pending request', exact: true }),
      'machine-rules-badge',
    );
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('region', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Links', exact: true }).click();
    await settings.getByRole('button', { name: `${name}, connected`, exact: true }).waitFor();
    assert(
      (await settings
        .locator('.settings-links [role="switch"], .settings-links select')
        .count()) === 0,
      'Links contains a permissions control',
    );
    await visual(page, settings.locator('.settings-links'), 'settings-links');
    await settings.locator('.settings-page__back').click();
    await row.click();
    await peer.stop();
    await visual(
      page,
      machine.getByText(`Can’t reach ${name}`, { exact: false }),
      'NXS3_03-machine-offline',
    );
    await links.getByRole('treeitem', { name: /^Studio PC, offline/ }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    writeFileSync(sshFault, 'Host key verification failed.');
    try {
      await machine.getByRole('button', { name: 'Connect', exact: true }).click();
      await visual(
        page,
        links.getByRole('treeitem', { name: /^Studio PC needs you:/ }),
        'panel-machine-needs-you',
      );
    } finally {
      rmSync(sshFault, { force: true });
    }
  } finally {
    await peer.stop();
  }
}

async function captureMachineUpdate(page, host, visual, sshFault) {
  const peer = await startServer('links-visual-update');
  try {
    const added = await openVisualMachine(host, peer, 'visual-update');
    assert(added?.ok, 'could not add the version-check fixture');
    const name = 'Archive workstation';
    await host.call('machines.rename', { machineId: added.machineId, name });
    await host.call('machines.disconnect', { machine: added.machineId });
    writeFileSync(sshFault, 'visual-older-peer');
    const update = await host.call('machines.connect', { machine: added.machineId });
    assert(
      update.error?.code === 'peer_incompatible',
      `expected an update refusal: ${JSON.stringify(update)}`,
    );
    const row = page.getByRole('treeitem', {
      name: `${name}, needs a Conduit update`,
      exact: true,
    });
    await row.click();
    const machine = page.locator('.link-page');
    await machine
      .getByRole('button', { name: 'Copy fix', exact: true })
      .waitFor({ state: 'visible' });
    await visual(
      page,
      machine.getByText('Needs a Conduit update.', { exact: false }),
      'machine-update-page',
    );
    await visual(page, row, 'panel-machine-update');
  } finally {
    rmSync(sshFault, { force: true });
    await peer.stop();
  }
}

async function captureMachineIdentity(page, host, visual) {
  const peer = await startServer('links-visual-before-reinstall');
  let replacement;
  try {
    const target = 'visual-reinstall';
    const added = await openVisualMachine(host, peer, target);
    assert(added?.ok, 'could not pin the pre-reinstall fixture');
    const name = 'Reinstalled PC';
    await host.call('machines.rename', { machineId: added.machineId, name });
    replacement = await startServer('links-visual-after-reinstall');
    const changed = await openVisualMachine(host, replacement, target);
    assert(
      changed.error?.code === 'identity-changed',
      `expected a changed identity: ${JSON.stringify(changed)}`,
    );
    const row = page.getByRole('treeitem', { name: `${name}, its identity changed`, exact: true });
    await visual(page, row, 'panel-machine-identity-changed');
    await row.press('Enter');
    await visual(
      page,
      page
        .locator('.link-page')
        .getByText(`Conduit on ${name} has a new identity.`, { exact: false }),
      'machine-identity-changed-page',
    );
  } finally {
    await replacement?.stop();
    await peer.stop();
  }
}

async function capturePersonIdentity(page, host, visual, profile) {
  const faultFile = join(profile, 'guest-identity-break');
  const peerFixture = JSON.stringify(
    join(REPO, 'test', 'e2e', 'fixtures', 'visual-guest-peer.cjs'),
  );
  const peer = await startServer('links-visual-guest-identity', {
    serverEnv: {
      CONDUIT_VISUAL_GUEST_IDENTITY_BREAK: faultFile,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${peerFixture}`]
        .filter(Boolean)
        .join(' '),
    },
  });
  try {
    const name = 'Jordan';
    const port = await guestPort();
    await host.call('serverSettings.patch', {
      patch: { networkBindHost: '127.0.0.1', networkPort: port },
    });
    await peer.c2.call('serverSettings.patch', { patch: { networkSelfName: name } });
    const invite = await host.call('pairing.start', { trust: 'guest' });
    const joiner = await peer.c2.call('pairing.join', {
      code: invite.code.join(' '),
      addresses: invite.inviteAddresses,
      expectedTrust: 'guest',
    });
    assert(
      await until(async () => {
        const states = await Promise.all([host.call('link.list'), peer.c2.call('link.list')]);
        return states.every((state) => state.pairing?.state === 'confirm');
      }, 20_000),
      'both profiles must agree before inducing a guest identity change',
    );
    await host.call('pairing.confirm', { pairingId: invite.pairingId, peerName: name });
    await peer.c2.call('pairing.confirm', { pairingId: joiner.pairingId, peerName: 'Ann' });
    const row = page.getByRole('treeitem', { name: `${name}, connected`, exact: true });
    await row.click();
    writeFileSync(faultFile, '');
    await visual(
      page,
      page
        .locator('.link-page__banner')
        .filter({ hasText: 'identity changed, so access is suspended' }),
      'person-identity-changed-banner',
    );
  } finally {
    await peer.stop();
    rmSync(faultFile, { force: true });
  }
}

async function captureOfflineGuest(page, profile, visual) {
  assert(process.platform === 'linux', 'Guest offline captures require Linux');
  const entrypoint = join(REPO, 'out', 'server', 'main.js');
  const pids = readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      try {
        const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
        const profileArg = args.indexOf('--user-data');
        return args[1] === entrypoint && profileArg > 0 && args[profileArg + 1] === profile;
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ESRCH' || error.code === 'EACCES')
          return false;
        throw error;
      }
    });
  assert(pids.length === 1, 'expected exactly one server in the disposable guest profile');
  const pid = Number(pids[0]);
  process.kill(pid, 'SIGSTOP');
  try {
    await visual(
      page,
      page.getByRole('treeitem', { name: 'Sam, slow connection', exact: true }),
      'panel-slow',
    );
    await visual(
      page,
      page.locator('.link-page__banner').filter({ hasText: 'Messages wait' }),
      'person-offline-banner',
    );
  } finally {
    process.kill(pid, 'SIGCONT');
  }
  await page
    .getByRole('treeitem', { name: 'Sam, connected', exact: true })
    .waitFor({ timeout: 30_000 });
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
  if (argv.includes('--skip-existing') && existsSync(path)) return 0;
  await waitForOpenAnimations(page);
  const png = await captureHiddenWindow(app);
  assert(png, `hidden window returned no pixels for ${name}`);
  writeFileSync(path, Buffer.from(png, 'base64'));
  console.log(`  ${theme}/${name}.png`);
  return 1;
}

async function captureLinks(theme, sceneNames, withOffline) {
  const dest = join(outDir, theme || 'default');
  mkdirSync(dest, { recursive: true });
  const userDataDir = guestLinksProfile(theme);
  const placementScene = 'links-placement-confirm';
  const wantsPlacement = sceneNames.includes(placementScene) || sceneNames.includes('links-all');
  const placementId = 'placement-scene';
  if (wantsPlacement) {
    writeFileSync(
      join(userDataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: placementId, name: 'Shared work', order: 0 }],
      }),
    );
    const mcpDir = join(userDataDir, 'conduit-mcp');
    mkdirSync(mcpDir, { recursive: true });
    writeFileSync(
      join(mcpDir, 'policy.json'),
      JSON.stringify({
        version: 1,
        profiles: [],
        overrides: [],
        migratedFrom: null,
        notes: { onScreenOnlyOffered: [] },
        assignments: [
          {
            point: { kind: 'default' },
            assignment: {
              profileId: 'worker',
              onScreenOnly: false,
              exceptions: [
                {
                  tool: 'close_session',
                  scope: { kind: 'space', projectId: placementId },
                  rule: { decision: 'allow' },
                },
              ],
            },
          },
        ],
      }),
    );
  }
  const sshFault = join(userDataDir, 'fake-ssh-failure');
  const { app, page, cleanup } = await launchApp({
    userDataDir,
    openFolder: false,
    // Captures are compared with the design references, which show the default background.
    defaultBackground: true,
    env: {
      CONDUIT_E2E: '1',
      ...isolatedHome(userDataDir).env,
      CONDUIT_SSH_PATH: process.execPath,
      FAKE_SSH_FAIL_FILE: sshFault,
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([
        join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs'),
      ]),
    },
  });
  const captured = new Set();
  let shots = 0;
  const finishedSelection = Symbol();
  const captureAll = sceneNames.includes('links-all');
  const prepare = setHiddenSceneSize;
  const capture = async (page, electronApp, name) => {
    if (wantsPlacement && name === 'links-panel-person-connected') {
      const host = await connectLinksHost(userDataDir);
      try {
        const state = await host.call('link.list', {});
        const guest = state.links.find((link) => link.trust === 'guest' && link.name === 'Sam');
        assert(guest, 'Expected the fixture guest Sam');
        await host.call('shares.setSpaceLevel', {
          linkId: guest.linkId,
          spaceId: placementId,
          level: 'message',
          confirmed: true,
        });
        const space = page.locator('.sidebar button[data-space-id][aria-label="Shared work"]');
        await page.keyboard.press('Escape');
        await space.click({ button: 'right' });
        await page.locator('.ctxmenu__item', { hasText: 'New agent in space' }).click();
        const dialog = page.getByRole('dialog', { name: 'New session' });
        const start = dialog.getByRole('button', { name: 'Start session', exact: true });
        if (!(await start.isEnabled())) {
          await evaluateMain(
            electronApp,
            (_electron, dir) => globalThis.__pickDirHook.queue([dir]),
            userDataDir,
          );
          await dialog.getByRole('button', { name: 'Add folder' }).click();
          await page.getByRole('menuitem', { name: /Browse/ }).click();
        }
        await start.click();
        const prompt = page.getByRole('alertdialog', { name: 'Start in “Shared work”?' });
        await prompt.getByText(/Sam will be able to message it/).waitFor({ state: 'visible' });
        await prompt.getByText(/allowing close session/).waitFor({ state: 'visible' });
        assert(await dialog.isVisible(), 'The New session dialog stays open behind consent');
        shots += await writeHiddenScene({
          app: electronApp,
          page,
          dest,
          theme,
          name: placementScene,
        });
        captured.add(placementScene);
        await prompt.getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.waitForFunction(() => document.activeElement?.textContent === 'Start session');
        if (!captureAll && sceneNames.every((scene) => captured.has(scene)))
          throw finishedSelection;
      } finally {
        host.close();
      }
    }
    if (!captureAll && !sceneNames.includes(name)) return;
    shots += await writeHiddenScene({ app: electronApp, page, dest, theme, name });
    captured.add(name);
    if (!captureAll && sceneNames.every((scene) => captured.has(scene))) throw finishedSelection;
  };
  const machineOnly = sceneNames.every((name) =>
    [
      'links-sidebar-sections',
      'links-sidebar-sections-compact',
      'links-machine-row-menu',
      'links-machine-rules-badge',
      'links-settings-links',
      'links-NX2_1_7-machine-online',
      'links-machine-mute',
      'links-NXS3_03-machine-offline',
      'links-panel-machine-needs-you',
      'links-panel-machine-update',
      'links-machine-update-page',
      'links-panel-machine-identity-changed',
      'links-machine-identity-changed-page',
      'links-person-identity-changed-banner',
    ].includes(name),
  );
  try {
    if (machineOnly) {
      await prepare(app);
      const host = await connectLinksHost(userDataDir);
      try {
        const visual = async (target, anchor, name) => {
          await anchor.waitFor({ state: 'visible' });
          if (sceneNames.includes(`links-${name}`)) await capture(target, app, `links-${name}`);
        };
        if (
          sceneNames.some(
            (name) =>
              ![
                'links-sidebar-sections',
                'links-sidebar-sections-compact',
                'links-panel-machine-update',
                'links-machine-update-page',
                'links-panel-machine-identity-changed',
                'links-machine-identity-changed-page',
                'links-person-identity-changed-banner',
              ].includes(name),
          )
        ) {
          await captureMachine(page, host, visual, sshFault);
        }
        if (
          sceneNames.some((name) =>
            ['links-panel-machine-update', 'links-machine-update-page'].includes(name),
          )
        ) {
          await captureMachineUpdate(page, host, visual, sshFault);
        }
        if (
          sceneNames.some((name) =>
            [
              'links-panel-machine-identity-changed',
              'links-machine-identity-changed-page',
            ].includes(name),
          )
        ) {
          await captureMachineIdentity(page, host, visual);
        }
        if (sceneNames.includes('links-person-identity-changed-banner')) {
          await capturePersonIdentity(page, host, visual, userDataDir);
        }
        if (
          sceneNames.some(
            (name) =>
              name === 'links-sidebar-sections' || name === 'links-sidebar-sections-compact',
          )
        ) {
          await captureSidebarSections(page, host, visual, userDataDir);
        }
      } finally {
        host.close();
      }
    } else {
      await driveGuestLinks(
        { app, page, userDataDir, log: console.log },
        {
          theme,
          withMachine: (target, host, visual) => captureMachine(target, host, visual, sshFault),
          withOffline: withOffline ? captureOfflineGuest : undefined,
          prepare,
          capture,
        },
      );
      if (captureAll) {
        const host = await connectLinksHost(userDataDir);
        try {
          const visual = async (target, anchor, name) => {
            await anchor.waitFor({ state: 'visible' });
            await capture(target, app, `links-${name}`);
          };
          await captureMachineIdentity(page, host, visual);
          await captureMachineUpdate(page, host, visual, sshFault);
          await capturePersonIdentity(page, host, visual, userDataDir);
          await captureSidebarSections(page, host, visual, userDataDir);
        } finally {
          host.close();
        }
      }
    }
    for (const name of sceneNames) {
      if (name !== 'links-all' && !captured.has(name))
        throw new Error(`Unknown Links scene: ${name}`);
    }
  } catch (error) {
    if (error !== finishedSelection) throw error;
  } finally {
    await cleanup();
  }
  return shots;
}

const MUTUAL_OLD_SCENE = 'links-add-mutual-old';

async function captureMutualOld(theme) {
  const { launchOldMutualDialog } = await import('../net-mutual-add.e2e.mjs');
  const fixture = await launchOldMutualDialog(theme);
  try {
    await waitForOpenAnimations(fixture.page);
    const png = await captureHiddenWindow(fixture.app);
    if (!png) throw new Error('The mutual-link refusal window could not be captured');
    const dest = join(outDir, theme || 'default');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, `${MUTUAL_OLD_SCENE}.png`), Buffer.from(png, 'base64'));
    return 1;
  } finally {
    await fixture.cleanup();
  }
}

const SHARED_SIZE_SCENES = ['links-size-letterbox', 'links-size-scaled', 'links-size-scroll'];

async function captureSharedSize(theme, names) {
  const { launchSharedSize, sizeWindow } = await import('../net-shared-size.e2e.mjs');
  const fixture = await launchSharedSize({
    theme,
    localSize: [Math.max(width, 1400), Math.max(height, 790)],
    remoteSize: [Math.min(width, 1130), Math.min(height, 690)],
  });
  const { local, remote, localPane, remotePane } = fixture;
  const dest = join(outDir, theme || 'default');
  mkdirSync(dest, { recursive: true });
  let shots = 0;
  const capture = async (surface, name) => {
    const file = join(dest, `${name}.png`);
    if (argv.includes('--skip-existing') && existsSync(file)) return;
    await waitForOpenAnimations(surface.page);
    const png = await captureHiddenWindow(surface.app);
    assert(png, `hidden window returned no pixels for ${name}`);
    writeFileSync(file, Buffer.from(png, 'base64'));
    shots++;
    console.log(`  ${theme}/${name}.png`);
  };
  try {
    if (names.includes('links-size-scaled')) {
      const sizing = (pane, key) =>
        pane.evaluate((node, id) => {
          const term = window.__terms?.[id];
          const screen = node.querySelector('.xterm-screen');
          const scroller = node.querySelector('.terminal-grid-scroll');
          if (!(term && screen && scroller)) return null;
          return {
            windowWidth: window.innerWidth,
            columns: term.cols,
            rows: term.rows,
            fontSize: term.options.fontSize,
            gridWidth: screen.clientWidth,
            viewportWidth: scroller.clientWidth,
            horizontalScroll: scroller.classList.contains('terminal-grid-scroll--wide'),
          };
        }, key);
      const localGrid = await sizing(localPane, fixture.sessionId);
      const initial = await sizing(remotePane, fixture.remoteKey);
      assert(localGrid && initial, 'The fixture must render both grids');
      console.log(
        `[shoot] ${theme} initial mirror: ${JSON.stringify({ owner: localGrid, mirror: initial })}`,
      );
      // The sidebars take a fixed share of the window. Size the fixture by the pane shortfall
      // so it lands above the scroll threshold even when Linux font metrics differ from Windows.
      if (initial.horizontalScroll) {
        const addWidth = Math.max(64, initial.gridWidth - initial.viewportWidth + 32);
        const fitWidth = Math.min(localGrid.windowWidth - 16, initial.windowWidth + addWidth);
        await sizeWindow(remote.app, fitWidth, Math.min(height, 690));
      }
      let fitted;
      const fits = await until(async () => {
        fitted = await sizing(remotePane, fixture.remoteKey);
        return (
          fitted &&
          fitted.gridWidth > 0 &&
          fitted.columns === localGrid.columns &&
          fitted.rows === localGrid.rows &&
          fitted.fontSize >= localGrid.fontSize * 0.7 &&
          fitted.fontSize < localGrid.fontSize &&
          !fitted.horizontalScroll &&
          fitted.gridWidth <= fitted.viewportWidth
        );
      }, 5000);
      assert(
        fits,
        `the scaled grid fits the remote pane at 70% or higher: ${JSON.stringify({ owner: localGrid, mirror: fitted })}`,
      );
      console.log(`[shoot] ${theme} fitted mirror: ${JSON.stringify(fitted)}`);
      await capture(remote, 'links-size-scaled');
    }
    if (names.includes('links-size-scroll')) {
      await sizeWindow(remote.app, Math.min(width, 1130), Math.min(height, 690));
      const scroll = remotePane.locator('.terminal-grid-scroll--wide');
      await scroll.waitFor({ state: 'visible' });
      await remotePane.getByRole('button', { name: 'Use this size' }).focus();
      await remote.page.keyboard.press('Tab');
      assert(
        await scroll.evaluate((node) => node === document.activeElement),
        'Tab focuses the mirror scrollbar',
      );
      await capture(remote, 'links-size-scroll');
    }
    if (names.includes('links-size-letterbox')) {
      await sizeWindow(remote.app, 930, 620);
      await remotePane.getByRole('button', { name: 'Use this size' }).click();
      await localPane.locator('.terminal-size-hint').waitFor({ state: 'visible' });
      await capture(local, 'links-size-letterbox');
    }
  } finally {
    await fixture.cleanup();
  }
  return shots;
}

const LINKED_REQUEST_SCENES = [
  'links-request-remote-choices',
  'links-request-no-detail',
  'links-request-answered',
];

async function captureLinkedRequests(theme, names, requests, startPair) {
  const dest = join(outDir, theme || 'default');
  mkdirSync(dest, { recursive: true });
  const pair = await startPair({
    electronProfile: true,
    serverEnv: {
      CONDUIT_SSH_PATH: process.execPath,
      CONDUIT_E2E_SSH_ARGS_PREFIX: JSON.stringify([
        join(REPO, 'test', 'e2e', 'fixtures', 'fake-ssh.cjs'),
      ]),
    },
  });
  let shots = 0;
  const captured = new Set();
  try {
    const { a, b } = pair;
    const version = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version;
    for (const server of [a, b]) {
      writeFileSync(
        join(server.userData, 'settings.json'),
        JSON.stringify({
          version: 1,
          settings: { theme: theme || undefined, lastSeenVersion: version },
        }),
      );
    }
    const { bId } = await requests.linkRequestPair(a, b);
    const agent = await startAgent(b);
    await requests.linkedPermissionUi(a, b, bId, agent, {
      expectedMachineName: 'fake',
      capture: async ({ app, page }, name) => {
        if (!names.includes(name)) return;
        await setHiddenSceneSize(app);
        const anchor =
          name === 'links-request-answered'
            ? page.locator('.needs-list [role="option"]', { hasText: 'Answered on' }).first()
            : page.locator('.reqtpl .permissions-request-body');
        await anchor.waitFor({ state: 'visible' });
        shots += await writeHiddenScene({ app, page, dest, theme, name });
        captured.add(name);
      },
    });
    assert(
      names.every((name) => captured.has(name)),
      'a requested permission scene was not reached',
    );
    return shots;
  } finally {
    await pair.stopAll();
  }
}

async function captureLinkedAgents(theme, names, fixture) {
  const dest = join(outDir, theme || 'default');
  mkdirSync(dest, { recursive: true });
  const launched = await launchApp({
    userDataDir: fixture.linkedAgentsProfile(theme),
    env: fixture.linkedAgentsEnv(),
    openFolder: false,
    // Captures are compared with the design references, which show the default background.
    defaultBackground: true,
  });
  const captured = new Set();
  let shots = 0;
  await fixture.runLinkedAgents(launched, {
    prepare: () => setHiddenSceneSize(launched.app),
    capture: async (name) => {
      if (!names.includes(name)) return;
      shots += await writeHiddenScene({ ...launched, dest, theme, name });
      captured.add(name);
    },
  });
  for (const name of names) assert(captured.has(name), `Missing linked agent scene ${name}`);
  return shots;
}

// ── main ─────────────────────────────────────────────────────────────────────

const remoteSettings = await import('../net-remote-settings.e2e.mjs');
const machineSettingsScenes = wanted.filter((name) =>
  remoteSettings.REMOTE_SETTINGS_SCENES.includes(name),
);
const remotePermissions = await import('../net-remote-permissions.e2e.mjs');
const remotePermissionScenes = wanted.filter((name) =>
  remotePermissions.REMOTE_PERMISSIONS_SCENES.includes(name),
);
const macApp = await import('./mac-app-scenes.mjs');
const machineScenes = [...machineSettingsScenes, ...remotePermissionScenes, ...macAppScenes];
const otherScenes = wanted.filter((name) => !machineScenes.includes(name));
const {
  scenes,
  links: requestedLinks,
  withOffline,
} = machineScenes.length && !otherScenes.length
  ? { scenes: [], links: [], withOffline: false }
  : process.platform === 'linux' &&
      otherScenes.length &&
      otherScenes.every((name) => isLibraryScene(name) && Object.hasOwn(SCENES, name))
    ? { scenes: otherScenes, links: [], withOffline: false }
    : selectScenes(otherScenes, process.platform, ['empty', ...Object.keys(SCENES)]);
const [
  { isolatedHome, until },
  { connectLinksHost, driveGuestLinks, guestLinksProfile, guestPort },
  harness,
  { startAgent, startServer, startServerPair },
  linkedAgents,
  linkedRequests,
  sharedSpaces,
  remoteManage,
  remoteStart,
] = await Promise.all([
  import('../conduit-mcp-helpers.mjs'),
  import('../guest-links-ui-flow.mjs'),
  import('../harness.mjs'),
  import('../net-helpers.mjs'),
  import('../net-remote-agents.e2e.mjs'),
  import('../net-requests.e2e.mjs'),
  import('../net-space-sync.e2e.mjs'),
  import('../net-remote-manage.e2e.mjs'),
  import('../net-remote-start.e2e.mjs'),
]);
const {
  assert,
  captureHiddenWindow,
  closeApp,
  finishScenario,
  launchApp,
  openChangesTab,
  openHistory,
  openReview,
  openSession,
  profileDir,
  REPO,
  runCommand,
  showRightView,
} = harness;

const themes = themeArg === 'all' ? THEMES : themeArg ? [themeArg] : [''];

console.log(
  `[shoot] ${scenes.length + requestedLinks.length + machineScenes.length} scene(s) × ${themes.length} theme(s) → ${outDir}`,
);
let linksShots = 0;
if (requestedLinks.length) {
  const errors = [];
  for (const theme of themes) {
    try {
      const allLinks = requestedLinks.includes('links-all');
      const sharedSize = allLinks
        ? SHARED_SIZE_SCENES
        : requestedLinks.filter((name) => SHARED_SIZE_SCENES.includes(name));
      const linkedAgentScenes = allLinks
        ? linkedAgents.REMOTE_AGENT_SCENES
        : requestedLinks.filter((name) => linkedAgents.REMOTE_AGENT_SCENES.includes(name));
      const linkedRequestScenes = allLinks
        ? LINKED_REQUEST_SCENES
        : requestedLinks.filter((name) => LINKED_REQUEST_SCENES.includes(name));
      const spaceScenes = allLinks
        ? sharedSpaces.SPACE_SCENES
        : requestedLinks.filter((name) => sharedSpaces.SPACE_SCENES.includes(name));
      const manageScenes = remoteManage.MANAGE_SCENES.filter(
        (name) => allLinks || requestedLinks.includes(name),
      );
      const startScenes = remoteStart.START_SCENES.filter(
        (name) => allLinks || requestedLinks.includes(name),
      );
      const otherLinks = requestedLinks.filter(
        (name) =>
          name !== MUTUAL_OLD_SCENE &&
          !SHARED_SIZE_SCENES.includes(name) &&
          !linkedAgents.REMOTE_AGENT_SCENES.includes(name) &&
          !LINKED_REQUEST_SCENES.includes(name) &&
          !sharedSpaces.SPACE_SCENES.includes(name) &&
          !manageScenes.includes(name) &&
          !startScenes.includes(name),
      );
      if (otherLinks.length) linksShots += await captureLinks(theme, otherLinks, withOffline);
      if (sharedSize.length) linksShots += await captureSharedSize(theme, sharedSize);
      if (linkedAgentScenes.length)
        linksShots += await captureLinkedAgents(theme, linkedAgentScenes, linkedAgents);
      if (linkedRequestScenes.length)
        linksShots += await captureLinkedRequests(
          theme,
          linkedRequestScenes,
          linkedRequests,
          startServerPair,
        );
      if (spaceScenes.length) {
        const dest = join(outDir, theme || 'default');
        mkdirSync(dest, { recursive: true });
        await sharedSpaces.runSpaceSync({
          theme,
          prepare: ({ app }) => setHiddenSceneSize(app),
          capture: async (name, launched) => {
            if (spaceScenes.includes(name))
              linksShots += await writeHiddenScene({ ...launched, dest, theme, name });
          },
        });
      }
      if (manageScenes.length || startScenes.length) {
        const dest = join(outDir, theme || 'default');
        mkdirSync(dest, { recursive: true });
        const captured = new Set();
        const capture = async (name, launched) => {
          if (!manageScenes.includes(name) && !startScenes.includes(name)) return;
          linksShots += await writeHiddenScene({ ...launched, dest, theme, name });
          captured.add(name);
        };
        const prepare = ({ app }) => setHiddenSceneSize(app);
        const old = 'links-agents-row-menu-old';
        if (manageScenes.some((name) => name !== old))
          await remoteManage.runRemoteManage({ theme, prepare, capture });
        if (manageScenes.includes(old))
          await remoteManage.runRemoteManage({ theme, legacy: true, prepare, capture });
        if (startScenes.length) await remoteStart.runRemoteStart({ theme, prepare, capture });
        for (const name of [...manageScenes, ...startScenes])
          assert(captured.has(name), `Missing remote management scene ${name}`);
      }
      if (allLinks || requestedLinks.includes(MUTUAL_OLD_SCENE))
        linksShots += await captureMutualOld(theme);
    } catch (error) {
      errors.push(error);
      console.error(`[shoot] ${theme || 'default'} Links failed`, error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'One or more Links capture runs failed');
}
for (const [selected, runScenarios] of [
  [machineSettingsScenes, remoteSettings.runRemoteSettings],
  [remotePermissionScenes, remotePermissions.runRemotePermissions],
  [macAppScenes, macApp.runMacAppScenes],
]) {
  if (!selected.length) continue;
  for (const theme of themes) {
    const dest = join(outDir, theme || 'default');
    mkdirSync(dest, { recursive: true });
    const captured = new Set();
    await runScenarios({
      theme,
      scenes: selected,
      prepare: ({ app }) => setHiddenSceneSize(app),
      capture: async (name, launched) => {
        linksShots += await writeHiddenScene({ ...launched, dest, theme, name });
        captured.add(name);
      },
    });
    assert(
      selected.every((name) => captured.has(name)),
      'A selected scene was not reached',
    );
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
assert(
  scenes.length || linksShots > 0,
  'No screenshots captured. Remove --skip-existing to recapture existing screenshots.',
);
console.log('[shoot] done');
if (
  machineScenes.length ||
  scenes.some(isLibraryScene) ||
  requestedLinks.some(
    (name) =>
      linkedAgents.REMOTE_AGENT_SCENES.includes(name) ||
      LINKED_REQUEST_SCENES.includes(name) ||
      sharedSpaces.SPACE_SCENES.includes(name) ||
      remoteManage.MANAGE_SCENES.includes(name) ||
      remoteStart.START_SCENES.includes(name),
  )
)
  await finishScenario(0);
