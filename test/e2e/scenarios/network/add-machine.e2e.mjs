import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { showMachines } from '../../helpers/dashboard.mjs';
import { peopleCloud } from '../../helpers/people-cloud.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { visibleBox } from '../../helpers/visible-box.mjs';
import { checkRemoteAgent, checkStartedTerminal, chooseRemoteAgent } from './remote-start.mjs';

let code = 0;
try {
  await twoEngines(
    'add-machine',
    async ({ page, peer, remote, cloud, owner, directory, bName }) => {
      // The person's own browser, where a new machine is confirmed.
      const cookie = cloud.signIn(owner.id);
      const browser = async (method, path) => {
        const reply = await fetch(`${cloud.origin}/v2/${path}`, {
          method,
          headers: {
            cookie,
            origin: cloud.origin,
            ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          },
          body: method === 'POST' ? '{}' : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(30000),
        });
        const answer = await reply.json();
        assert(answer.ok, `${method} ${path}: ${answer.error}`);
        return answer.value;
      };
      phase('take the second machine out, so that it can join as a new one');
      await browser('DELETE', `devices/${remote}`);
      assert(
        await pollUntil(
          async () => (await peer.c2.call('network.state', {})).value?.state === 'signed_out',
          65000,
        ),
        'The removed machine never left',
      );
      const { content } = await showMachines(page);
      await content
        .getByRole('article', { name: bName, exact: true })
        .waitFor({ state: 'detached' });

      phase('the command names this Cloud, for each system');
      await content.getByRole('button', { name: 'Add a machine', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a machine' });
      await visibleBox(page, dialog, 'Add a machine');
      await dialog.getByText(`curl -fsSL ${cloud.origin}/install | sh`, { exact: true }).waitFor();
      await dialog.getByRole('radio', { name: 'Linux', exact: true }).focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await dialog.getByText(`irm ${cloud.origin}/install.ps1 | iex`, { exact: true }).waitFor();
      await dialog.getByText('Waiting', { exact: true }).waitFor();

      phase('the machine joins, and the dialog names it and opens its page');
      const joining = await peer.c2.call('network.join', { origin: cloud.origin });
      assert(joining.ok, joining.error);
      const path = `join/${encodeURIComponent(joining.value.code)}/connect`;
      const [{ machine }, retried] = await Promise.all([
        browser('POST', path),
        browser('POST', path),
      ]);
      assert.equal(retried.machine, machine, 'Two Connect presses must join the same machine');
      assert.notEqual(machine, remote, 'A removed machine joins as a new one');
      const open = dialog.getByRole('button', { name: 'Open', exact: true });
      await visibleBox(page, open, 'Open');
      // The first heartbeat replaces the provisional join name with the Engine's saved name.
      await dialog.getByRole('status').getByText(bName, { exact: true }).waitFor();
      assert.equal((await directory()).machines.filter((row) => row.id === machine).length, 1);
      await open.click();
      await dialog.waitFor({ state: 'detached' });
      const machines = page.getByRole('region', { name: 'Machines', exact: true });
      await machines.getByRole('heading', { name: bName, exact: true }).waitFor();
      await machines.getByRole('region', { name: 'Access', exact: true }).waitFor();

      phase('C03: double-click Start and verify one running session on the new machine');
      const newAgent = await chooseRemoteAgent(page, bName);
      await newAgent.getByRole('button', { name: 'Start', exact: true }).dblclick();
      await newAgent.waitFor({ state: 'hidden' });
      const session = await checkRemoteAgent(peer, machine, directory);
      await checkStartedTerminal(page, session);
    },
    { createCloud: peopleCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
