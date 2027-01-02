// An agent of another machine asks this one for something that needs its owner. The owner sees the question
// under the bell and answers it, at the machine itself and in the browser.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  finishScenario,
  openAccountSettings,
  openNeedsYou,
  phase,
  pollUntil,
  REPO,
} from '../../harness.mjs';
import { agentRecords, callTool, startAgent } from '../../helpers/net-helpers.mjs';
import { pickOption } from '../../helpers/select-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

const click = async (page, locator) => {
  await locator.scrollIntoViewIfNeeded();
  await visibleBox(page, locator, 'the Settings control');
  await locator.click();
};

const evidence = join(REPO, '.autoloop', 'runs', 's5-answer');

/** Its own machine lets the agent start terminals; as shipped it refuses. */
async function allowTerminals(peer, sessionId) {
  await peer.c2.call('ui.presence', {
    windows: [
      {
        windowId: 1,
        focused: true,
        ready: true,
        visibleSessionIds: [],
        ownedSessionIds: [sessionId],
      },
    ],
  });
  const { editToken } = (await peer.c2.call('events.subscribe')).mcp.policy;
  const exception = {
    tool: 'open_terminal',
    scope: { kind: 'anywhere' },
    rule: { decision: 'allow', when: 'always' },
  };
  const saved = await peer.c2.call('mcp.fromRenderer', {
    windowId: 1,
    message: {
      type: 'mcp:saveAssignment',
      requestId: 1,
      point: { kind: 'session', sessionId },
      assignment: { profileId: 'worker', onScreenOnly: false, exceptions: [exception] },
      expectedToken: editToken,
    },
  });
  assert(saved.reply?.result?.ok, JSON.stringify(saved.reply));
}

/** The owner's way to a machine's rule: Settings › Permissions › Agents. */
async function machineRule(page, name) {
  await openAccountSettings(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await click(page, settings.getByRole('button', { name: 'Permissions', exact: true }));
  await click(page, settings.getByRole('tab', { name: 'Agents', exact: true }));
  const role = `Role for ${name}`;
  const row = settings
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: role, exact: true }) });
  await click(page, row.getByRole('rowheader'));
  const drawer = settings.locator('aside.permissions-drawer');
  await drawer.waitFor();
  return { settings, drawer, row };
}

async function editRule(page, drawer) {
  await click(page, drawer.locator('summary', { hasText: 'Advanced settings' }));
  await click(page, drawer.getByRole('button', { name: 'Edit assignment', exact: true }));
}

async function applyRule(page, settings, captureReview = false) {
  const staged = settings.locator('.permission-stage-bar');
  await click(page, staged.getByRole('button', { name: 'Review', exact: true }));
  const review = page.getByRole('dialog', { name: 'Review', exact: true });
  const change = review.locator('.permission-review__change').filter({ hasText: 'open_terminal' });
  await change.getByText(/^Ask(?: ·|$)/).waitFor();
  if (captureReview) await page.screenshot({ path: join(evidence, 'rule-review.png') });
  await click(page, review.getByRole('button', { name: 'Apply', exact: true }));
  await review.waitFor({ state: 'detached' });
  await staged.waitFor({ state: 'detached' });
}

async function ruleShown(row, drawer, name, role, changes) {
  const shown = await row
    .getByRole('button', { name: `Role for ${name}`, exact: true })
    .textContent();
  assert.equal(shown, role);
  const exceptions = drawer.locator('.permissions-agents-drawer__changes li');
  assert.equal(await exceptions.count(), changes, 'the controller has the wrong number of changes');
  if (changes > 0) {
    await exceptions.getByText('open_terminal', { exact: true }).waitFor();
    await exceptions.getByText(/Ask/).waitFor();
  }
}

/** This machine asks before the other one's agents start a terminal here. */
async function askBeforeTerminals(page, name) {
  const { settings, drawer, row } = await machineRule(page, name);
  await editRule(page, drawer);
  await pickOption(page, drawer, 'Role', 'Worker');
  const add = drawer.getByRole('group', { name: 'Add exception' });
  for (const [field, choice] of [
    ['Action', 'Run a program'],
    ['Decision', 'Ask'],
  ]) {
    await click(page, add.getByRole('button', { name: field, exact: true }));
    await click(page, page.getByRole('menuitem', { name: choice, exact: true }));
  }
  // A field's name stays on one line beside its select.
  const word = await add.getByText('Decision', { exact: true }).boundingBox();
  assert(word.width > word.height, `the field name wrapped: ${word.width} x ${word.height}`);
  await click(page, add.getByRole('button', { name: 'Add exception', exact: true }));
  await click(page, drawer.getByRole('button', { name: 'Stage change', exact: true }));
  await applyRule(page, settings, true);
  await ruleShown(row, drawer, name, 'Worker', 1);
  await page.screenshot({ path: join(evidence, 'rule-saved.png') });
  await closeSettings(page);
}

async function removeRule(page, name) {
  const { settings, drawer, row } = await machineRule(page, name);
  await editRule(page, drawer);
  await click(page, drawer.getByRole('button', { name: 'Review reset', exact: true }));
  await applyRule(page, settings);
  // Without a rule the owner's own machine leads again.
  await ruleShown(row, drawer, name, 'Lead', 0);
  await closeSettings(page);
}

async function closeSettings(page) {
  const settings = page.locator('.settings-page');
  await click(page, settings.getByRole('button', { name: 'Back to Conduit' }));
  await settings.waitFor({ state: 'hidden' });
}

let code = 0;
try {
  mkdirSync(evidence, { recursive: true });
  await twoEngines(
    'answer-agent-of-other-machine',
    async ({ page, peer, cloud, local, remote, directory }) => {
      const { machines } = await directory();
      const nameOf = (id) => machines.find((m) => m.id === id).name;
      const here = nameOf(local);
      phase('the owner sets the other machine’s rule in Settings');
      await askBeforeTerminals(page, nameOf(remote));
      const agent = await startAgent(peer, [], 'Release notes');
      await allowTerminals(peer, agent.sessionId);
      const results = () =>
        agentRecords(peer, agent.sessionId, 'RESULT').filter((row) => row.tool === 'open_terminal');

      async function ask() {
        const before = results().length;
        await callTool(
          peer,
          agent,
          'open_terminal',
          { machine: here, path: peer.work, command: 'bash' },
          { waitForResult: false },
        );
        return async () => {
          const answered = await pollUntil(async () => results()[before], 30000);
          assert(answered, 'The agent never heard back');
          return JSON.stringify(answered.result);
        };
      }
      async function answer(target, label, shot) {
        await openNeedsYou(target);
        const row = target.locator('.needs-row').first();
        await row.click();
        const question = target.getByRole('region', { name: /^Permission request from / });
        // The row has to say what it would run, and who asks by the agent's name.
        await question.getByText('Run a program', { exact: true }).waitFor();
        await question.getByText(/^bash · /).waitFor();
        await question.getByText(/Release notes · Second computer/).waitFor();
        const button = question.getByRole('button', { name: label, exact: true });
        await visibleBox(target, button, `${label} in the question`);
        assert.equal(await question.getByRole('button', { name: /always/i }).count(), 0);
        await target.screenshot({ path: join(evidence, `${shot}.png`) });
        await button.click();
        // Denying opens a panel for a reason first.
        if (label === 'Deny ▾')
          await question.getByRole('button', { name: 'Deny', exact: true }).click();
        await question.waitFor({ state: 'detached' });
      }

      phase('the owner denies it at the machine the question is for');
      const denied = await ask();
      await answer(page, 'Deny ▾', 'desktop');
      assert.match(await denied(), /denied/);

      phase('the owner allows it once in the browser');
      await webAccount(
        'answer-agent-owner',
        async ({ page: browser, login }) => {
          await login();
          const allowed = await ask();
          await answer(browser, 'Allow once', 'browser');
          assert.doesNotMatch(await allowed(), /"error"|denied|timeout/);
        },
        cloud,
      );

      phase('the owner removes the rule');
      await removeRule(page, nameOf(remote));
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
