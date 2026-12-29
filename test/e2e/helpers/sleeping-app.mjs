import assert from 'node:assert/strict';
import { hcTerminalOf, logicalLines, ownHc, pollUntil } from '../harness.mjs';
import { openMachine, runningAgent, showMachines } from './dashboard.mjs';
import { observeTerminals } from './people.mjs';
import { publishedAgent, twoEngines } from './two-engines.mjs';

// Longer than the relay, a ping or a call waits. The admission is ended by hand: it lasts five minutes.
const ASLEEP_MS = 45_000;
/** Windows has no signal that pauses a program. */
export const canSleep = process.platform !== 'win32';

/** An agent of a second machine is open in the app, and nothing is clicked from there on. */
export function withRemoteTerminal(scenario, run) {
  return twoEngines(
    scenario,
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
      const [device] = devices;
      const endAdmission = () => cloud.endAdmissions(device.id);

      await observeTerminals(page);
      const { content } = await showMachines(page);
      await openMachine(content, bName);
      await runningAgent(content, name).click();
      assert(await pollUntil(() => has('E2E-READY'), 20_000), 'The remote terminal did not open');
      await page.locator('.termpane:visible .xterm').click();

      await run({
        cloud,
        remote,
        device: device.id,
        paused,
        endAdmission,
        async comesBack(marker) {
          const sent = ownHc(peer.userData, ['send', source.address, marker]);
          assert.equal(sent.status, 0, sent.out);
          const shown = await pollUntil(() => has(`ECHO:${marker}`), 60_000);
          const why = (await paused.count()) ? await paused.first().innerText() : 'no notice';
          assert(
            shown,
            `The terminal did not come back by itself after ${marker}. It says: ${why}`,
          );
          assert(await pollUntil(async () => !(await paused.count()), 10_000), `It says: ${why}`);
          const typed = `typed-${marker}`;
          await page.keyboard.insertText(typed);
          assert(
            await pollUntil(() => has(`ECHO:${typed}`), 10_000),
            'The terminal took no typing after it came back',
          );
        },
        /** The admission has ended by the time it wakes up. */
        async sleep(beforeWaking = () => {}) {
          const { pid } = app.process();
          process.kill(pid, 'SIGSTOP');
          try {
            await new Promise((resolve) => setTimeout(resolve, ASLEEP_MS));
            endAdmission();
            beforeWaking();
          } finally {
            process.kill(pid, 'SIGCONT');
          }
        },
      });
    },
    { cloudOptions: { closesExpired: false } },
  );
}
