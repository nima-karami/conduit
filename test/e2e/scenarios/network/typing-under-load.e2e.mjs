import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { openAgentOnMachine, showMachines } from '../../helpers/dashboard.mjs';
import { observeTerminals } from '../../helpers/people.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';

const RELAY_MS = 100;
const BUSY_TERMINALS = 4;
const TEXT = 'every key arrives while other agents print '.repeat(2).trim();
const KEY_EVERY_MS = 100;
/** There and back takes 200 ms. The rest is for a slow test machine. */
const ARRIVES_MS = 2_000;

const program = (id, source) => ({
  id,
  label: id,
  command: process.execPath,
  args: ['-e', source],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
});
const PRINTS = program(
  'e2e-prints',
  String.raw`process.stdin.setRawMode(true);process.stdin.resume();let n=0;setInterval(()=>process.stdout.write('\x1b[HPrinted '+n+++' '+'.'.repeat(400)),20)`,
);
const ECHOES = program(
  'e2e-echoes',
  `process.stdin.setRawMode(true);process.stdout.write('$ ');process.stdin.on('data',d=>process.stdout.write(d))`,
);

/** Notes when each key was pressed, and when the other computer's echo of it was in the terminal. */
function timeKeys(id) {
  const term = window.__terms[id];
  const pressed = [];
  const echoed = [];
  window.__keys = { pressed, echoed };
  term.onData((data) => {
    for (const _ of data) pressed.push(performance.now());
  });
  term.onWriteParsed(() => {
    const { active } = term.buffer;
    const count = (active.baseY + active.cursorY) * term.cols + active.cursorX - '$ '.length;
    while (echoed.length < count) echoed.push(performance.now());
  });
}

let code = 0;
try {
  await twoEngines(
    'typing-under-load',
    async ({ cloud, page, peer, bName, remote }) => {
      await observeTerminals(page);
      const firstRow = (id) =>
        page.evaluate(
          (id) => window.__terms[id]?.buffer.active.getLine(0)?.translateToString(true),
          id,
        );
      const open = async (agent, name, first) => {
        const { content } = await showMachines(page);
        const { sessionId } = await peer.c2.call('sessions.create', {
          agentId: agent.id,
          home: peer.work,
          name,
        });
        assert((await peer.c2.call('sessions.start', { sessionId })).ok);
        await openAgentOnMachine(content, bName, name);
        const id = `machine:${remote}:${sessionId}`;
        const shows = async () => (await firstRow(id))?.startsWith(first);
        assert(await pollUntil(shows, 15_000, 20), `${name} never showed its first line`);
        return id;
      };

      phase('open agents that print all the time, and one to type into');
      const busy = [];
      for (let n = 1; n <= BUSY_TERMINALS; n++)
        busy.push(await open(PRINTS, `Prints ${n}`, 'Printed'));
      const quiet = await open(ECHOES, 'Echoes', '$');
      const take = page.getByRole('button', { name: 'Take control', exact: true });
      if (await take.isVisible()) await take.click();
      await page.evaluate((id) => window.__terms[id].focus(), quiet);
      cloud.delayRelay(RELAY_MS);

      phase('all of them still print here');
      const rows = () => Promise.all(busy.map(firstRow));
      const before = await rows();
      assert(
        await pollUntil(async () => (await rows()).every((row, i) => row !== before[i]), 15_000),
        'A terminal in the background got no output, so there is no load to type under',
      );

      phase('every key comes back in time');
      await page.evaluate(timeKeys, quiet);
      await page.keyboard.type(TEXT, { delay: KEY_EVERY_MS });
      await pollUntil(
        () => page.evaluate((n) => window.__keys.echoed.length >= n, TEXT.length),
        ARRIVES_MS,
        20,
      );
      const { pressed, echoed } = await page.evaluate(() => window.__keys);
      const took = pressed.map((at, i) => (i < echoed.length ? Math.round(echoed[i] - at) : null));
      console.log(`Keys came back after ${took.map((ms) => ms ?? 'never').join(' ')} ms`);
      assert.equal(pressed.length, TEXT.length, 'Not every key reached the terminal');
      assert(!took.includes(null), 'Keys did not come back from the other computer');
      assert(Math.max(...took) < ARRIVES_MS, 'A key took too long to come back');
    },
    { peerAgents: [PRINTS, ECHOES] },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
