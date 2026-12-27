import assert from 'node:assert/strict';
import {
  finishScenario,
  hcTerminalOf,
  logicalLines,
  ownHc,
  phase,
  pollUntil,
} from '../../harness.mjs';
import { openMachine, runningAgent, showMachines } from '../../helpers/dashboard.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const LINES = 80;

let code = 0;
try {
  await twoEngines('terminal-reconnect-history', async ({ cloud, page, peer, remote, bName }) => {
    const name = 'Long terminal';
    const { sessionId } = await peer.c2.call('sessions.create', {
      agentId: ECHO_AGENT,
      home: peer.work,
      name,
    });
    assert((await peer.c2.call('sessions.start', { sessionId })).ok);
    const id = `machine:${remote}:${sessionId}`;
    const source = hcTerminalOf(peer.userData, sessionId);
    assert(source, 'The second Engine did not start a terminal');
    const print = (line) => {
      const sent = ownHc(peer.userData, ['send', source.address, line]);
      assert.equal(sent.status, 0, sent.out);
    };
    // The program answers the Enter after each line too, with nothing behind its `ECHO:`.
    const shown = async () =>
      ((await logicalLines(page, id)) ?? [])
        .map((line) => line.trim())
        .filter((line) => /^ECHO:./.test(line));
    const showsLast = (line) =>
      pollUntil(async () => (await shown()).at(-1) === `ECHO:${line}`, 20_000);

    await observeTerminals(page);
    const { content } = await showMachines(page);
    await openMachine(content, bName);
    await runningAgent(content, name).click();
    assert(
      await pollUntil(
        async () => (await logicalLines(page, id))?.some((line) => line.trim() === 'E2E-READY'),
        20_000,
      ),
      'The window did not open the terminal',
    );
    phase('print more than one screen');
    const before = Array.from({ length: LINES }, (_, i) => `line-${i + 1}`);
    for (const line of before) {
      print(line);
      assert(await showsLast(line), `The window did not show ${line}`);
    }

    const paused = page
      .locator('.term-paused__label:visible')
      .getByText('Can’t reach Conduit Cloud.', { exact: true });
    for (const round of [1, 2]) {
      phase(`drop the line, print meanwhile, and come back (${round})`);
      cloud.setAvailable(false);
      assert(await pollUntil(() => paused.isVisible(), 60_000), 'The terminal did not pause');
      const missed = [`missed-${round}-a`, `missed-${round}-b`];
      for (const line of missed) {
        print(line);
        assert(
          await pollUntil(
            () => ownHc(peer.userData, ['read', source.address]).out.includes(`ECHO:${line}`),
            8_000,
          ),
          `The terminal did not print ${line}`,
        );
      }
      cloud.setAvailable(true);
      before.push(...missed);
      assert(await showsLast(before.at(-1)), 'The window did not get what it missed');
      const lines = await shown();
      console.log(`[terminal-reconnect-history] round ${round}: ${lines.length} lines`);
      assert.deepEqual(
        lines,
        before.map((line) => `ECHO:${line}`),
      );
    }
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
