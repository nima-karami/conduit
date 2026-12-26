import assert from 'node:assert/strict';
import { finishScenario, openNeedsYou, phase, pollUntil } from '../../harness.mjs';
import { askingAgent } from '../../helpers/asking-agent.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { assignProfileCas } from '../../helpers/permissions-policy-helpers.mjs';
import { pickOption } from '../../helpers/select-helpers.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';

const wait = 30000;
let code = 0;
try {
  await twoEngines('permissions-other-machine', async ({ page, peer, remote, bName }) => {
    phase('open a session that runs on the other machine');
    const name = 'Payment tests';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: 'e2e-fake-mcp',
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    const { content } = await showMachines(page);
    await content
      .getByRole('article', { name: bName, exact: true })
      .getByRole('button', { name, exact: true })
      .click();
    const id = `machine:${remote}:${sessionId}`;
    const row = page.locator(`.session[data-sessionid="${id}"]`);
    await visibleBox(page, row, 'session of the other machine');

    const saved = async () => (await peer.c2.call('events.subscribe')).mcp.policy.assignments;
    const own = async () =>
      (await saved()).find(({ point }) => point.kind === 'session' && point.sessionId === sessionId)
        ?.assignment;
    const drawer = page.locator('.workspace-permissions__content aside.permissions-drawer');
    const permissions = page.locator('.ctxmenu__item', { hasText: /^Permissions/ });
    const openMenu = async () => {
      await row.click({ button: 'right' });
      await visibleBox(page, permissions, 'Permissions in the session menu');
      await permissions.click();
    };

    phase('pick a role from its menu; it is reviewed here and saved there');
    await openMenu();
    const lead = page.getByRole('menuitemradio', { name: 'Lead', exact: true });
    await visibleBox(page, lead, 'Lead in the role list');
    await lead.click();
    await visibleBox(page, drawer, 'permissions drawer');
    await drawer.getByText(bName, { exact: false }).first().waitFor();
    phase('check a request and replay the draft against the other machine’s Activity');
    const there = (await peer.c2.call('events.subscribe')).sessions.find((s) => s.id === sessionId);
    await pickOption(page, drawer, 'Session', there.name);
    await pickOption(page, drawer, 'Target session', there.name);
    await drawer.getByRole('button', { name: 'Check request', exact: true }).click();
    await drawer
      .getByRole('status')
      .filter({
        hasText:
          /Runtime conditions have not been evaluated|Policy changed|invalid or unsupported|check is unavailable/,
      })
      .first()
      .waitFor();
    assert.match(await drawer.innerText(), /Runtime conditions have not been evaluated/);
    await drawer.getByRole('button', { name: 'Compare Activity', exact: true }).click();
    await drawer.getByText(/changed of .* evaluated since/).waitFor();
    const confirm = drawer.getByRole('button', { name: 'Confirm and save', exact: true });
    await visibleBox(page, confirm, 'Confirm and save');
    assert.equal(await own(), undefined, 'the role was saved before it was confirmed');
    await confirm.click();
    await drawer.waitFor({ state: 'detached' });
    assert(
      await pollUntil(async () => (await own())?.profileId === 'lead', wait),
      `The other machine has ${JSON.stringify(await saved())}`,
    );

    phase('a change made on that machine shows in the menu here');
    const changed = await assignProfileCas(peer.c2, { kind: 'session', sessionId }, 'observer', {
      claimSessions: true,
    });
    assert(changed.reply?.result?.ok, JSON.stringify(changed.reply));
    const role = drawer.getByRole('button', { name: 'Role', exact: true });
    const shown = async () => {
      await openMenu();
      await page.locator('.ctxmenu__item', { hasText: 'Customize…' }).click();
      await role.waitFor();
      const value = (await role.textContent()).toLowerCase();
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      return value;
    };
    assert(await pollUntil(async () => (await shown()) === 'observer', wait), await shown());

    phase('its Activity and its Agents page are those of the other machine');
    await openMenu();
    await page.locator('.ctxmenu__item', { hasText: 'Customize…' }).click();
    await drawer.getByRole('button', { name: 'View Activity', exact: true }).click();
    const settings = page.getByRole('region', { name: 'Settings', exact: true });
    await settings.getByRole('heading', { name: `MCP on ${bName}`, exact: true }).waitFor();
    const filter = settings.getByRole('combobox', { name: 'Session', exact: true });
    await visibleBox(page, filter, 'session filter');
    assert.equal(await filter.inputValue(), sessionId);
    await settings.getByRole('button', { name: 'Back to Conduit', exact: true }).click();
    await openMenu();
    await page.locator('.ctxmenu__item', { hasText: 'Customize…' }).click();
    await drawer.getByRole('button', { name: 'Open in MCP › Agents', exact: true }).click();
    await settings.getByRole('heading', { name: `MCP on ${bName}`, exact: true }).waitFor();
    await settings.locator('.permissions-drawer__title', { hasText: name }).waitFor();
    await settings.getByRole('button', { name: 'Back to Conduit', exact: true }).click();

    phase('answer a permission request from the other computer in Needs you');
    const agent = await askingAgent({ peer, bName });
    await agent.openAgent(page);
    const result = await agent.ask(agent.typedThere, 'permitted');
    await openNeedsYou(page);
    const request = page.locator('.needs-list [role="option"]').filter({ hasText: bName });
    await request.click();
    await page
      .locator('.needs-permission')
      .getByRole('button', { name: 'Allow once', exact: true })
      .click();
    assert.doesNotMatch(await result(), /denied|timeout|null/);
    await page.keyboard.press('Escape');

    phase('Why opens the refusal on the computer where it happened');
    const snapshot = await peer.c2.call('events.subscribe');
    const caller = snapshot.sessions.find((s) => s.name === 'Release notes');
    assert(caller);
    const deny = await peer.c2.call('mcp.fromRenderer', {
      windowId: 1,
      message: {
        type: 'mcp:saveAssignment',
        requestId: 2,
        point: { kind: 'session', sessionId: caller.id },
        assignment: {
          profileId: 'worker',
          exceptions: [
            {
              tool: 'attach_folder',
              scope: { kind: 'anywhere' },
              rule: { decision: 'deny', when: 'always', reach: 'any' },
            },
          ],
          onScreenOnly: false,
        },
        expectedToken: snapshot.mcp.policy.editToken,
      },
    });
    assert(deny.reply?.result?.ok);
    await agent.typedThere(`call attach_folder ${JSON.stringify({ path: peer.work })}`);
    await page.getByRole('button', { name: 'Why?', exact: true }).click();
    await settings.getByRole('heading', { name: `MCP on ${bName}`, exact: true }).waitFor();
    await settings.getByRole('cell', { name: 'attach_folder', exact: true }).first().waitFor();
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
