import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { canSleep, withRemoteTerminal } from '../../helpers/sleeping-app.mjs';

let code = 0;
try {
  await withRemoteTerminal(
    'terminal-after-sleep',
    async ({ cloud, remote, paused, endAdmission, comesBack, sleep }) => {
      phase('the admission ends, and the terminal has to be opened again');
      endAdmission();
      cloud.goOffline(remote);
      assert(await pollUntil(() => paused.count(), 60_000), 'The terminal did not pause');
      cloud.goOnline(remote);
      await comesBack('admission');

      if (canSleep) {
        phase('the app sleeps, and wakes up with everything overdue at once');
        await sleep();
        await comesBack('sleep');
      }
    },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
