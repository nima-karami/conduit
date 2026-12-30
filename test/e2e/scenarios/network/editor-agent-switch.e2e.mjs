import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  defaultShellAgent,
  finishScenario,
  fixtureMkdtemp,
  openSession,
  phase,
  pollUntil,
  showRightView,
} from '../../harness.mjs';
import { commitBase, git } from '../../helpers/changes-fixture.mjs';
import {
  callTool,
  fakeAgentProfile,
  openFake,
  tapMcp,
} from '../../helpers/conduit-mcp-helpers.mjs';
import { openMessageFilter, setMessageFilter } from '../../helpers/messages-controls.mjs';
import {
  callTool as callPeerTool,
  startAgent as startPeerAgent,
} from '../../helpers/net-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const scenario = 'editor-agent-switch';
const evidence = process.env.CONDUIT_EDITOR_ACCEPTANCE_EVIDENCE;
const size = { width: 1440, height: 900 };

async function record(page, state) {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  const zones = {
    appBar: '.topbar',
    leftPane: '.sidebar',
    tabs: '.tabbar',
    agentBar: '.session-bar',
    rightRail: '.right-rail',
    rightPane: '#right-pane',
    bottomBar: '[data-status-bar]',
    dashboard: '.dash',
    settings: '[role="region"][aria-label="Settings"]',
    floating: '.ctxmenu, .palette, .needs-dialog, [role="dialog"]',
  };
  const controls = await page.evaluate((areas) => {
    const selector =
      'button, input, select, textarea, a[href], summary, [role="menuitem"], [role="treeitem"], [role="tab"]';
    return Object.fromEntries(
      Object.entries(areas).map(([zone, location]) => [
        zone,
        [...document.querySelectorAll(location)].flatMap((root) =>
          [...root.querySelectorAll(selector)]
            .filter((control) => control.checkVisibility({ visibilityProperty: true }))
            .map((control) => ({
              label: control.getAttribute('aria-label') || control.textContent?.trim() || null,
              title: control.getAttribute('title'),
              role: control.getAttribute('role') ?? control.tagName.toLowerCase(),
              disabled: control.matches(':disabled, [aria-disabled="true"]'),
              shortcut: control.getAttribute('aria-keyshortcuts'),
              pressed: control.getAttribute('aria-pressed'),
              action:
                control.getAttribute('data-agent-action') ||
                control.getAttribute('data-right-view'),
            })),
        ),
      ]),
    );
  }, zones);
  writeFileSync(join(evidence, `${state}.json`), JSON.stringify(controls, null, 2));
  await page.screenshot({ path: join(evidence, `${state}.png`) });
}

async function startAgent(page, root, name) {
  const home = join(root, name);
  const file = `${name}.txt`;
  mkdirSync(home);
  writeFileSync(join(home, file), 'Before\n');
  commitBase(home);
  git(home, 'branch', '-M', name);
  writeFileSync(join(home, file), 'After\n');
  const agent = await openFake(page, home);
  const subject = `${name} report`;
  const sent = await callTool(page, agent.sessionId, 'send_message', {
    to: ['you'],
    subject,
    body: subject,
  });
  assert.equal(sent.recipients?.[0]?.status, 'queued', JSON.stringify(sent));
  return { ...agent, name, file, subject };
}

function agentRow(page, id) {
  return page.locator(`.sidebar [data-sessionid="${id}"]`);
}

async function pickAgent(page, agent) {
  const row = agentRow(page, agent.sessionId);
  await row.locator('[data-agent-action="select"]').click();
  await page
    .locator(`.sidebar [data-sessionid="${agent.sessionId}"][aria-current="true"]`)
    .waitFor();
  await page.locator('.location').getByText(agent.name, { exact: true }).waitFor();
}

async function workbench(page, agent, other, capture) {
  const terminal = page.locator(`.termhost[data-sessionid="${agent.sessionId}"]:visible`);
  await terminal.locator('.xterm-screen').waitFor();
  assert.equal(await page.locator('.termhost:visible').count(), 1);
  await page.waitForFunction(({ id, expected }) => window.__capBy?.[id]?.includes(expected), {
    id: agent.sessionId,
    expected: agent.subject,
  });
  await page.waitForFunction(
    (id) =>
      document.querySelector(`.termhost[data-sessionid="${id}"] .session-bar`)?.checkVisibility(),
    agent.sessionId,
  );
  await page
    .locator('[data-status-item="branch"]:visible')
    .filter({ hasText: new RegExp(`^${agent.name}$`) })
    .waitFor();
  for (const view of ['files', 'changes']) {
    await showRightView(page, view);
    const panel = page.locator(`#right-pane[data-right-view="${view}"]`);
    await panel.getByText(agent.file, { exact: true }).waitFor();
    assert.equal(await panel.getByText(other.file, { exact: true }).count(), 0);
    if (capture) await record(page, `editor-${view}`);
  }
}

async function messages(page, agent, other) {
  const pane = page.locator('#right-pane[data-right-view="messages"]');
  const scope = await openMessageFilter(page, 'This agent');
  assert.equal(
    await scope.getAttribute('aria-checked'),
    'true',
    'This agent follows the selection',
  );
  await page.keyboard.press('Escape');
  assert.equal(await pane.locator('.mcpmsg__scopetext').textContent(), agent.name);
  const names = pane.locator('.attention-row__name');
  await names.getByText(agent.subject, { exact: true }).waitFor();
  assert.equal(await names.getByText(other.subject, { exact: true }).count(), 0);
}

/** A plain terminal has no handle: Messages says so instead of waiting, and shows nobody else's. */
async function noMessagesFor(page, others) {
  await showRightView(page, 'messages');
  const pane = page.locator('#right-pane[data-right-view="messages"]');
  await pane.getByText('No messages match this filter', { exact: true }).waitFor();
  assert.equal(await pane.locator('[aria-busy="true"]').count(), 0);
  assert.equal(await pane.getByRole('listitem').count(), 0);
  for (const subject of others) {
    assert.equal(
      await pane.locator('.attention-row__name').getByText(subject, { exact: true }).count(),
      0,
    );
  }
  return pane;
}

const appBar = (page) =>
  page.locator('.topbar').evaluate((bar) => {
    const chrome = bar.cloneNode(true);
    chrome.querySelector('.location')?.remove();
    return chrome.innerHTML;
  });

let code = 0;
try {
  const fake = fakeAgentProfile(scenario);
  await twoEngines(
    scenario,
    async ({ page, peer, directory, remote }) => {
      await page.setViewportSize(size);
      await tapMcp(page);
      const root = fixtureMkdtemp(scenario);
      const first = await startAgent(page, root, 'first-agent');
      const second = await startAgent(page, root, 'second-agent');
      const shared = 'Both agents report';
      const sent = await callTool(page, first.sessionId, 'send_message', {
        to: ['you', second.handle],
        subject: shared,
        body: 'A shared conversation',
      });
      assert(
        sent.recipients?.every(({ status }) => status === 'queued'),
        JSON.stringify(sent),
      );

      await page.getByRole('radio', { name: 'Editor', exact: true }).click();
      await page.locator('.dash').waitFor({ state: 'hidden' });

      phase('the first agent owns the terminal, Files, Changes and scoped Messages');
      await pickAgent(page, first);
      await workbench(page, first, second, true);
      await showRightView(page, 'messages');
      await setMessageFilter(page, 'This agent', true);
      await messages(page, first, second);
      await record(page, 'editor-first-agent');
      const before = await appBar(page);

      phase('switch the selected agent while leaving Messages open');
      await pickAgent(page, second);
      await record(page, 'editor-second-agent');
      assert.equal(await appBar(page), before, 'only location changes in the app bar');
      await messages(page, second, first);
      await workbench(page, second, first, false);

      phase('keep a shared conversation and leave an unsent reply with its own conversation');
      await showRightView(page, 'messages');
      const pane = page.locator('#right-pane[data-right-view="messages"]');
      const thread = (subject) =>
        pane.locator('.attention-row__open').filter({
          has: page.locator('.attention-row__name').and(page.getByText(subject, { exact: true })),
        });
      const reply = pane.getByRole('button', { name: 'Reply', exact: true });
      const back = pane.getByRole('button', { name: 'Back to threads', exact: true });
      const log = pane.getByRole('log');
      const draft = pane.locator('textarea');
      await thread(shared).click();
      await log.waitFor();
      await pickAgent(page, first);
      assert.match(await log.textContent(), /A shared conversation/);
      await back.click();

      await thread(first.subject).click();
      await reply.click();
      await draft.fill('Draft for the first agent');
      await pickAgent(page, second);
      await messages(page, second, first);
      assert.equal(await draft.count(), 0);
      await record(page, 'editor-second-agent-while-first-has-draft');

      await pickAgent(page, first);
      await thread(first.subject).click();
      await reply.click();
      assert.equal(await draft.inputValue(), 'Draft for the first agent');
      await record(page, 'editor-first-agent-returned-draft');

      phase('an explicit Messages route keeps its destination until another agent is picked');
      await pane.getByRole('button', { name: 'Cancel', exact: true }).click();
      await agentRow(page, second.sessionId).click({ button: 'right' });
      await page.locator('.ctxmenu__item', { hasText: /^Open messages$/ }).click();
      const explicitScope = pane.locator('.mcpmsg__scopetext');
      await explicitScope.waitFor();
      assert.equal(await explicitScope.textContent(), second.name);
      await thread(second.subject).waitFor();
      assert.equal(await thread(first.subject).count(), 0);
      assert.equal(await agentRow(page, first.sessionId).getAttribute('aria-current'), 'true');
      await pickAgent(page, second);
      await messages(page, second, first);
      await pickAgent(page, first);
      await messages(page, first, second);

      phase('pick an agent on the second Engine and return to the local agent');
      const remoteName = 'remote-agent';
      const remoteSubject = 'Remote agent conversation';
      const remoteAgent = await startPeerAgent(peer, [], remoteName);
      const mailed = await callPeerTool(peer, remoteAgent, 'send_message', {
        to: ['you'],
        subject: remoteSubject,
        body: 'From the other computer',
      });
      assert.equal(mailed.recipients?.[0]?.status, 'queued', JSON.stringify(mailed));
      assert(
        await pollUntil(async () =>
          (await directory()).sessions.some(
            (row) => row.machine === remote && row.session === remoteAgent.sessionId,
          ),
        ),
      );
      const remoteRow = page
        .getByRole('tree', { name: 'Agents', exact: true })
        .getByRole('treeitem', { name: /remote-agent/ });
      await remoteRow.press('Enter');
      await page.locator('.location').getByText(remoteName, { exact: true }).waitFor();
      await showRightView(page, 'messages');
      await messages(page, { name: remoteName, subject: remoteSubject }, first);
      assert.equal(await thread(second.subject).count(), 0);
      await record(page, 'editor-remote-agent');
      await pickAgent(page, first);
      await messages(page, first, { subject: remoteSubject });

      phase('a plain terminal has nothing in Messages until all of them are asked for');
      const shellHome = join(root, 'plain-shell');
      mkdirSync(shellHome);
      const shell = await openSession(page, { path: shellHome });
      await agentRow(page, shell).locator('[data-agent-action="select"]').click();
      const subjects = [first.subject, second.subject, remoteSubject];
      const plain = await noMessagesFor(page, subjects);
      await record(page, 'editor-plain-shell');
      await pickAgent(page, second);
      await messages(page, second, first);
      await agentRow(page, shell).locator('[data-agent-action="select"]').click();
      await noMessagesFor(page, subjects);
      await plain.getByRole('button', { name: 'Show all', exact: true }).click();
      await plain
        .locator('.attention-row__name')
        .getByText(first.subject, { exact: true })
        .waitFor();
      await pickAgent(page, first);
      await setMessageFilter(page, 'This agent', true);
      await messages(page, first, second);

      phase('a plain terminal on the second Engine says the same');
      const { sessionId: remoteShell } = await peer.c2.call('sessions.create', {
        agentId: defaultShellAgent(),
        home: peer.work,
        roots: [],
        name: 'remote-shell',
      });
      peer.c2.notify('term.resize', { sessionId: remoteShell, cols: 100, rows: 30 });
      const started = await peer.c2.call('sessions.start', { sessionId: remoteShell });
      assert(started.ok, JSON.stringify(started));
      const remoteShellRow = page
        .getByRole('tree', { name: 'Agents', exact: true })
        .getByRole('treeitem', { name: /remote-shell/ });
      await remoteShellRow.press('Enter');
      await page.locator('.location').getByText('remote-shell', { exact: true }).waitFor();
      await noMessagesFor(page, subjects);
      await record(page, 'editor-remote-plain-shell');
    },
    {
      prepareDesktop: (profile) =>
        copyFileSync(join(fake, 'agents.json'), join(profile, 'agents.json')),
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
