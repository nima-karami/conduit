import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { seedAgents, shareSpace } from '../../helpers/dashboard.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';

let code = 0;
try {
  await twoEngineDirectory('signed-in-directory', async (fixture) => {
    const { peer, remote, local, directory } = fixture;
    phase('verify both enrolled computers from the signed-in browser');
    const { machines } = await directory();
    assert.equal(machines.length, 2);
    assert.deepEqual(new Set(machines.map((m) => m.id)), new Set([local, remote]));
    const { lead, worker, sessionId } = await seedAgents(fixture);
    const { id, name } = shareSpace(fixture);
    phase('read the full report with its cross-machine opener and shared space');
    const data = await directory();
    assert.equal(data.sessions.length, 500);
    const child = data.sessions.find((s) => s.title === worker);
    assert(child);
    assert.equal(child.state, 'ended');
    assert.notEqual(child.machine, remote);
    assert.deepEqual(child.openedBy, { machine: remote, session: sessionId });
    assert(
      data.sessions.some(
        (s) =>
          s.machine === remote &&
          s.session === sessionId &&
          s.title === lead &&
          s.state !== 'ended',
      ),
    );
    assert.equal(data.spaces.filter((s) => s.id === id && s.name === name).length, 1);
    assert.equal(new Set(data.spaces.find((s) => s.id === id).people).size, 2);
    phase('leave the second Engine without signing out the first');
    assert((await peer.c2.call('network.leave', {})).ok);
    assert(
      await pollUntil(
        async () => {
          const next = await directory();
          return (
            !next.machines.some((m) => m.id === remote && m.online) &&
            next.machines.some((m) => m.id === local && m.online)
          );
        },
        65000,
        1000,
      ),
      'Only the second Engine should go away',
    );
  });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
