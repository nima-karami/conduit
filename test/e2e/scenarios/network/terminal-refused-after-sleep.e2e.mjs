import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { canSleep, withRemoteTerminal } from '../../helpers/sleeping-app.mjs';

// Longer than the half minute in which a refusal passes for access that is not known yet.
const REFUSED_MS = 60_000;

let code = 0;
try {
  await withRemoteTerminal(
    'terminal-refused-after-sleep',
    async ({ cloud, remote, device, paused, endAdmission, comesBack, sleep }) => {
      phase('the line is lost, and the machine refuses this device once it is back');
      const refuse = () => cloud.unknownToMachines(device);
      if (canSleep) await sleep(refuse);
      else {
        endAdmission();
        cloud.goOffline(remote);
        assert(await pollUntil(() => paused.count(), 60_000), 'The terminal did not pause');
        refuse();
        cloud.goOnline(remote);
      }
      assert(await pollUntil(() => paused.count(), 60_000), 'The machine did not refuse');

      phase('it refuses for longer than access takes to be heard of');
      await new Promise((resolve) => setTimeout(resolve, REFUSED_MS));
      assert(await paused.count(), 'The terminal came back while the machine refused it');

      phase('it lets the device in again, and tells nobody');
      cloud.unknownToMachines(null);
      await comesBack('refused');
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
