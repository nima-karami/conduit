import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  evaluateMain,
  openAccountSettings,
  openNeedsYou,
  openSession,
  phase,
  removeDir,
  runScenario,
  statusBar,
  statusItem,
  typeLine,
} from '../../harness.mjs';
import {
  attentionRow,
  bell,
  bellAttention,
  burst,
  completionsOf,
  rowMenu,
  rowState,
  SPAWN_GRACE_WAIT_MS,
  STAYS_MS,
  selectRow,
  sessionOf,
  sleep,
  waitBellAttention,
  waitCompletions,
  waitRowState,
} from '../../helpers/attention-footer-helpers.mjs';
import { commitBase, git } from '../../helpers/changes-fixture.mjs';
import {
  callTool,
  clickAskAnswer,
  FAKE_AGENT_ID,
  fakeAgentProfile,
  openFake,
  resultAfter,
  setGlobalPolicy,
  startCall,
  tapMcp,
  toolsSeen,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

const SUBJECT = 'status bar check';

async function startStatusReporter(page, sessionId) {
  // Keep the reporter in the foreground so the shell prompt cannot supersede its Blocked report.
  await typeLine(
    page,
    sessionId,
    `node -e "require('node:readline').createInterface({input:process.stdin}).on('line',state=>process.stdout.write(String.fromCharCode(27)+']7501;state='+state+String.fromCharCode(7)));console.log('status-reporter-'+'ready')"`,
  );
  await page.waitForFunction(
    (id) => (window.__capBy?.[id] ?? '').includes('status-reporter-ready'),
    sessionId,
    { timeout: 15_000 },
  );
}

const itemText = async (page, item) => {
  if (item === 'commands') return page.locator('.omnibar').getAttribute('title');
  const loc = statusItem(page, item);
  return (await loc.count()) === 0 ? null : ((await loc.textContent()) ?? '').trim();
};

/** Wait until a footer item reads `want` (null: absent); throws with the last read. */
async function waitItem(page, item, want, what, ms = 15_000) {
  const deadline = Date.now() + ms;
  let got = null;
  while (Date.now() < deadline) {
    got = await itemText(page, item);
    if (got === want) return;
    await sleep(100);
  }
  assert(
    false,
    `${what}: footer ${item} reads ${JSON.stringify(got)}, want ${JSON.stringify(want)}`,
  );
}

async function checkUpdateLabelFits(app, page, log) {
  const size = await evaluateMain(app, ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const previous = win.getContentSize();
    win.setContentSize(1320, 820);
    return previous;
  });
  try {
    await page.waitForFunction(() => innerWidth === 1320 && innerHeight === 820);
    for (const [status, label] of [
      ['downloading', 'Updating · 42%'],
      ['ready', 'Update ready'],
    ]) {
      await evaluateMain(
        app,
        ({ BrowserWindow }, state) => {
          BrowserWindow.getAllWindows()[0].webContents.send('to-webview', {
            type: 'updateStatus',
            status: state,
            version: '9.9.9',
            percent: 42,
          });
        },
        status,
      );
      const icon = page.getByRole('button', { name: label, exact: true });
      await icon.waitFor();
      const bounds = await icon.boundingBox();
      assert(bounds && bounds.x + bounds.width <= 1320, `${label} fits the app bar`);
      for (const field of ['machine', 'branch', 'worktree']) {
        assert(await statusItem(page, field).isVisible(), `hides ${field}`);
      }
      log(`${label} remains visible beside the location strip`);
    }
  } finally {
    await evaluateMain(
      app,
      ({ BrowserWindow }, previous) => {
        BrowserWindow.getAllWindows()[0].webContents.send('to-webview', {
          type: 'updateStatus',
          status: 'up-to-date',
        });
        BrowserWindow.getAllWindows()[0].setContentSize(...previous);
      },
      size,
    );
  }
}

await runScenario(
  'status-bar',
  async ({ app, page, log }) => {
    await tapMcp(page);
    const root = mkdtempSync(join(tmpdir(), 'conduit-status-bar-'));
    const main = join(root, 'main');
    mkdirSync(main);
    writeFileSync(join(main, 'readme.txt'), 'status bar fixture\n');
    commitBase(main);
    git(main, 'branch', '-M', 'sb-main');
    const linkedName = `wt-linked-${'long-name-'.repeat(6)}`;
    const linkedBranch = `sb-wt-${'long-branch-'.repeat(6)}`;
    const linked = join(root, linkedName);
    git(main, 'worktree', 'add', '-q', '-b', linkedBranch, linked);
    const work = join(root, 'work');
    const target = join(root, 'target');
    mkdirSync(work);
    mkdirSync(target);

    phase('branch and worktree of the active session');
    const M = await openSession(page, { path: main });
    const W = await openSession(page, { path: linked });
    await selectRow(page, M);
    await statusBar(page).waitFor({ state: 'visible', timeout: 15_000 });
    assert(
      (await statusBar(page).getAttribute('aria-label')) === 'Session status',
      `footer label: ${await statusBar(page).getAttribute('aria-label')}`,
    );
    await waitItem(page, 'machine', 'This computer', 'machine');
    await waitItem(page, 'branch', 'sb-main', 'a plain repo');
    assert((await itemText(page, 'worktree')) === null, 'a plain repo showed a worktree item');
    await selectRow(page, W);
    await waitItem(page, 'branch', linkedBranch, 'a linked worktree');
    await waitItem(page, 'worktree', `worktree ${linkedName}`, 'a linked worktree');
    await checkUpdateLabelFits(app, page, log);
    await selectRow(page, M);
    await waitItem(page, 'worktree', null, 'back on the plain repo');
    await waitItem(
      page,
      'commands',
      'Search sessions, agents, files (Ctrl + P)',
      'default openCommands hint',
    );
    log('branch / worktree / default hint ✓');

    phase('more sessions');
    const D = await openSession(page, { path: project });
    const R = await openSession(page, { path: project });
    const B = await openSession(page, { path: project });
    await startStatusReporter(page, R);
    const A = await openFake(page, work);
    log('sessions', JSON.stringify({ M, W, D, R, B, A: A.sessionId }));
    await selectRow(page, A.sessionId);
    await sleep(SPAWN_GRACE_WAIT_MS);

    phase('a Done session is not counted');
    await selectRow(page, A.sessionId);
    const d0 = await completionsOf(page, D);
    await burst(page, D, 'd1');
    await waitCompletions(page, D, d0 + 1, 'a background run');
    await waitRowState(page, D, 'Done', 'an unseen run');
    // The legacy flag the old header chip counted: up for D, and still not counted here.
    assert(
      await until(async () => (await sessionOf(page, D))?.needsAttention === true, 10_000),
      'D never raised its legacy needsAttention, so this check would prove nothing',
    );
    assert(
      (await bellAttention(page)) === null,
      `Done counted: ${JSON.stringify(await bellAttention(page))}`,
    );
    await sleep(STAYS_MS);
    assert(
      (await bellAttention(page)) === null,
      `Done counted: ${JSON.stringify(await bellAttention(page))}`,
    );
    log('finished-unseen not counted ✓');

    phase('asks, then sessions, then messages');
    // Worker's own open_session is ask · viewing · move yes, so restoring the default is all inherit.
    await setGlobalPolicy(page, 'open_session', {
      access: 'inherit',
      when: 'inherit',
      move: 'inherit',
    });
    assert(
      await until(() => toolsSeen(A.sessionId).includes('open_session'), 15_000),
      'A never listed open_session',
    );
    const sent = await callTool(page, A.sessionId, 'send_message', {
      to: ['you'],
      subject: SUBJECT,
      body: 'the footer routes here last',
    });
    assert(sent.recipients?.[0]?.status === 'queued', `send to you: ${JSON.stringify(sent)}`);
    const messageNews = await attentionRow(page, 'a message for you');
    assert(
      await messageNews.evaluate((row) => row.closest('.needs-news') !== null),
      'an ordinary message appears in the news',
    );
    await page.locator('.needs-bell .needs-bell__dot').waitFor();
    await waitBellAttention(page, null, 'an ordinary message has no needs count');
    await page.keyboard.press('Escape');
    await bell(page, B);
    await typeLine(page, R, 'working');
    await waitRowState(page, R, 'Working', 'R reported Working');
    await typeLine(page, R, 'blocked');
    await waitRowState(page, R, 'Needs you', 'R reported Blocked');
    await waitRowState(page, B, 'Needs you', 'B rang a bell');
    const before = await startCall(page, A.sessionId, 'open_session', {
      path: target,
      agent: FAKE_AGENT_ID,
      focus: false,
    });
    const card = page.locator('.askcard');
    await card.waitFor({ timeout: 10_000 });
    await waitBellAttention(page, 2, 'the approval and R count; B, D and the message are news');
    await waitRowState(page, A.sessionId, 'Needs you', 'a pending ask on its caller');
    assert((await rowState(page, D)) === 'Done', `D left Done: ${await rowState(page, D)}`);
    await openNeedsYou(page);
    await page
      .locator('.needs-dialog')
      .getByRole('option')
      .filter({ hasText: A.handle })
      .first()
      .click();
    await page.getByRole('button', { name: 'Show approval card', exact: true }).click();
    assert(
      await until(() => page.evaluate(() => !!document.activeElement?.closest('.askcard')), 5_000),
      'the footer did not focus the approval card',
    );
    await clickAskAnswer(page, 'deny');
    const denied = await resultAfter(A.sessionId, before, 10_000);
    assert(denied?.error?.code === 'denied', `deny: ${JSON.stringify(denied)}`);
    await card.waitFor({ state: 'detached', timeout: 5_000 });
    assert(
      await until(async () => (await rowState(page, A.sessionId)) !== 'Needs you', 5_000),
      'A still reads Needs you after its ask was answered',
    );
    await waitBellAttention(page, 1, 'after the ask');
    await openNeedsYou(page);
    await page
      .locator('.needs-dialog .attention-row:not([data-news]) [data-attention-kind="session"]')
      .press('o');
    await page.waitForFunction(
      (id) =>
        document
          .querySelector(`[data-agent-tree] .session[data-sessionid="${id}"]`)
          ?.getAttribute('aria-current') === 'true',
      R,
      { timeout: 5_000 },
    );
    await typeLine(page, R, 'idle');
    await waitBellAttention(page, null, "R's prompt cleared, so its request resolved");
    log('ask → card, then the request → its terminal, in order ✓');

    phase('snooze takes a ringing agent out of the news');
    await openNeedsYou(page);
    const newsAgents = '.needs-dialog .needs-news button[data-attention-kind="session"]';
    const beforeSnooze = await page.locator(newsAgents).count();
    assert(beforeSnooze >= 2, 'the ringing and finished agents are both in the news');
    await page.keyboard.press('Escape');
    await rowMenu(page, B, 'Snooze for 10 minutes');
    await openNeedsYou(page);
    assert(
      await until(
        async () => (await page.locator(newsAgents).count()) === beforeSnooze - 1,
        10_000,
      ),
      'snoozing removes one agent from the news',
    );
    await waitBellAttention(page, null, 'snoozing news leaves the needs count unchanged');
    const raw = (await sessionOf(page, B))?.attentionReason;
    assert(raw === 'blocked' || raw === 'bell', `snooze changed the server's fact: ${raw}`);
    log('snooze ✓');

    phase('a message entry opens its thread');
    await (await attentionRow(page, 'a message for you')).click();
    await page
      .locator('#right-pane[data-right-view="messages"]')
      .waitFor({ state: 'visible', timeout: 10_000 });
    const barTitle = page.locator('.mcpmsg__bartitle');
    await barTitle.waitFor({ timeout: 5_000 });
    const opened = (await barTitle.textContent())?.trim();
    assert(opened === SUBJECT, `the footer opened thread ${JSON.stringify(opened)}`);
    await waitBellAttention(page, null, 'every entry handled');
    log('message → thread; no needs count ✓');

    phase('the commands hint follows a rebind');
    await openAccountSettings(page);
    await page.locator('.settings__navitem', { hasText: 'Shortcuts' }).click();
    await page.locator('.shortcuts').waitFor({ state: 'visible', timeout: 5_000 });
    await page
      .getByRole('button', { name: 'Record shortcut for Command palette', exact: true })
      .click();
    await page.keyboard.press('Control+Alt+J');
    await page
      .locator('.shortcuts__row', {
        has: page.locator('.shortcuts__desc', { hasText: /^Command palette/ }),
      })
      .locator('.shortcuts__keys kbd', { hasText: 'Ctrl + Alt + J' })
      .first()
      .waitFor({ timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.locator('.settings-page').first().waitFor({ state: 'detached', timeout: 5_000 });
    await waitItem(
      page,
      'commands',
      'Search sessions, agents, files (Ctrl + P)',
      'the search tooltip after rebinding commands',
    );
    await page.keyboard.press('Control+Alt+J');
    await page.locator('.palette__input').waitFor();
    // The first Escape empties the field, the second closes.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    log('commands rebound and search keeps its own shortcut ✓');

    phase('no active session: machine and counts only');
    for (const s of await page.evaluate(() => (window.__sessions || []).map((x) => x.id))) {
      await page.evaluate((id) => window.agentDeck.post({ type: 'kill', id }), s);
    }
    assert(
      await until(() => page.evaluate(() => (window.__sessions || []).length === 0), 15_000),
      'sessions survived kill',
    );
    await statusBar(page).waitFor({ state: 'detached', timeout: 10_000 });
    await removeDir(root, { budgetMs: 10_000 });
  },
  { userDataDir: fakeAgentProfile('status-bar') },
);
