/**
 * Sessions come back when the program that holds their terminals is killed while the app stays open:
 *   - two terminals start again by themselves as empty shells in their folder;
 *   - a session with a command of its own, and one closed before, do not;
 *   - lost again within 15 minutes, nothing starts by itself.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  assert,
  hcTerminalOf,
  openSession,
  ownHc,
  PROBE_AGENT_ID,
  phase,
  probeProfile,
  runScenario,
} from '../../harness.mjs';
import { until } from '../../helpers/conduit-mcp-helpers.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();
const probe = probeProfile('sessions-return');
writeFileSync(
  join(probe.userDataDir, 'settings.json'),
  JSON.stringify({ version: 1, settings: { restoreSessions: true, autoRelaunchStale: true } }),
);

const sessions = (page) => page.evaluate(() => window.__sessions || []);
const running = async (page, id) => {
  const s = (await sessions(page)).find((x) => x.id === id);
  return s?.status === 'running' && s.runtime?.spawn === 'live';
};

await runScenario(
  'sessions-return',
  async ({ page, userDataDir, log }) => {
    const addressOf = (id) => {
      try {
        return hcTerminalOf(userDataDir, id)?.address ?? null;
      } catch {
        return null;
      }
    };
    const killHolder = () => {
      const { holder } = ownHc(userDataDir, ['server', 'status', '--json']).json();
      assert(holder?.pid, `no holder in the core's status: ${JSON.stringify(holder)}`);
      process.kill(holder.pid, 'SIGKILL');
      log(`killed holder ${holder.pid}`);
    };

    phase('four sessions, one of them closed');
    const a = await openSession(page, { path: project });
    const b = await openSession(page, { path: project });
    const probed = await openSession(page, { path: project, agentId: PROBE_AGENT_ID });
    const closed = await openSession(page, { path: project });
    for (const id of [a, b, probed, closed])
      assert(await until(() => running(page, id), 20_000), `${id} never ran`);
    assert(
      await until(() => probe.records('READY').length === 1, 20_000),
      'Probe never became ready',
    );
    await page.evaluate((id) => window.agentDeck.post({ type: 'kill', id }), closed);
    assert(
      await until(async () => !(await sessions(page)).some((s) => s.id === closed), 10_000),
      'the session was not closed',
    );
    const before = [a, b].map(addressOf);
    assert(before.every(Boolean), 'A shell has no terminal address before the crash');

    phase('the holder is killed');
    killHolder();
    const back = await until(async () => {
      const now = [a, b].map(addressOf);
      return (
        now.every((address, i) => address && address !== before[i]) &&
        (await running(page, a)) &&
        (await running(page, b))
      );
    }, 90_000);
    assert(back, `they did not come back: ${JSON.stringify(await sessions(page))}`);
    assert(!addressOf(probed), 'the session with its own program was started again');
    assert(probe.records('READY').length === 1, 'its program ran twice');
    assert(!(await sessions(page)).some((s) => s.id === closed), 'the closed session is back');

    phase('and again');
    killHolder();
    assert(await until(async () => !(await running(page, a)), 60_000), 'the loss was not noticed');
    const restarted = await until(() => [a, b].some((id) => addressOf(id)), 15_000);
    assert(!restarted, 'A shell came back a second time');
  },
  { userDataDir: probe.userDataDir },
);
