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
import { observeTerminals } from '../../helpers/people.mjs';
import { publishedAgent, twoEngines } from '../../helpers/two-engines.mjs';

// Longer than the relay, a ping or a call waits. The admission is ended by hand: it lasts five minutes.
const ASLEEP_MS = 45_000;
// Longer than the half minute in which a refusal passes for access that is not known yet.
const REFUSED_MS = 60_000;

let code = 0;
try {
  await twoEngines(
    'terminal-after-sleep',
    async (fixture) => {
      const { app, cloud, page, peer, remote, bName } = fixture;
      const name = 'Awake elsewhere';
      const sessionId = await publishedAgent(fixture, { name });
      const id = `machine:${remote}:${sessionId}`;
      const source = hcTerminalOf(peer.userData, sessionId);
      assert(source, 'The second Engine did not start a terminal');
      const has = async (text) =>
        (await logicalLines(page, id))?.some((line) => line.trim() === text);
      const paused = page.locator('.term-paused__label:visible');
      const answered = await page.evaluate(() =>
        window.agentDeck.network.invoke({ op: 'cloud', route: 'GET account', request: {} }),
      );
      const devices = answered.value.devices.filter((device) => device.kind === 'client');
      assert.equal(devices.length, 1);
      const endAdmission = () => cloud.endAdmissions(devices[0].id);

      await observeTerminals(page);
      const { content } = await showMachines(page);
      await openMachine(content, bName);
      await runningAgent(content, name).click();
      assert(await pollUntil(() => has('E2E-READY'), 20_000), 'The remote terminal did not open');

      // Nothing is clicked from here on.
      const comesBack = async (marker) => {
        const sent = ownHc(peer.userData, ['send', source.address, marker]);
        assert.equal(sent.status, 0, sent.out);
        const shown = await pollUntil(() => has(`ECHO:${marker}`), 60_000);
        const why = (await paused.count()) ? await paused.first().innerText() : 'no notice';
        assert(shown, `The terminal did not come back by itself after ${marker}. It says: ${why}`);
        assert(await pollUntil(async () => !(await paused.count()), 10_000), `It says: ${why}`);
        const typed = `typed-${marker}`;
        await page.keyboard.insertText(typed);
        assert(
          await pollUntil(() => has(`ECHO:${typed}`), 10_000),
          'The terminal took no typing after it came back',
        );
      };
      await page.locator('.termpane:visible .xterm').click();

      phase('the admission ends, and the terminal has to be opened again');
      endAdmission();
      cloud.goOffline(remote);
      assert(await pollUntil(() => paused.count(), 60_000), 'The terminal did not pause');
      cloud.goOnline(remote);
      await comesBack('admission');

      // Windows has no signal that pauses a program.
      if (process.platform !== 'win32') {
        phase('the app sleeps, and wakes up with everything overdue at once');
        const { pid } = app.process();
        process.kill(pid, 'SIGSTOP');
        try {
          await new Promise((resolve) => setTimeout(resolve, ASLEEP_MS));
          endAdmission();
        } finally {
          process.kill(pid, 'SIGCONT');
        }
        await comesBack('sleep');

        phase('the app sleeps, and the machine refuses it for a while after the line is back');
        process.kill(pid, 'SIGSTOP');
        try {
          await new Promise((resolve) => setTimeout(resolve, ASLEEP_MS));
          endAdmission();
          cloud.unknownToMachines(devices[0].id);
        } finally {
          process.kill(pid, 'SIGCONT');
        }
        assert(await pollUntil(() => paused.count(), 60_000), 'The machine did not refuse');
        await new Promise((resolve) => setTimeout(resolve, REFUSED_MS));
        assert(await paused.count(), 'The terminal came back while the machine refused it');
        cloud.unknownToMachines(null);
        await comesBack('refused');
      }
    },
    { cloudOptions: { closesExpired: false } },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
