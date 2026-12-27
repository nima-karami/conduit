/**
 * A timed message is typed once, also when the engine stops in the middle of typing it. The agent is
 * an hc terminal, so it runs on through both stops and would act on a second copy.
 *   - A normal restart starts no other message, waits for the one under way, and types its Enter.
 *   - A killed engine leaves the text without an Enter. The next one does not type it again: it asks
 *     under the bell, and "Send again" sends it once.
 * The agent prints all the time, so the engine waits its full 5 s for quiet between text and Enter.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, openSession, phase, pollUntil, profileDir, runScenario } from '../../harness.mjs';
import { workFolder } from '../../helpers/auto-resume-helpers.mjs';
import { enginePid, restartEngine } from '../../helpers/engine-process.mjs';

const userDataDir = profileDir('timed-message-restart');
const received = join(userDataDir, 'received.log');
const agent = join(userDataDir, 'noisy-agent.mjs');
const agentId = 'e2e-noisy';
writeFileSync(
  agent,
  `import { appendFileSync } from 'node:fs';
process.stdin.setRawMode?.(true);
process.stdin.on('data', (d) => appendFileSync(${JSON.stringify(received)}, d));
setInterval(() => process.stdout.write('.'), 100);
appendFileSync(${JSON.stringify(received)}, '');
`,
);
writeFileSync(
  join(userDataDir, 'agents.json'),
  JSON.stringify([
    {
      id: agentId,
      label: 'Noisy',
      command: process.execPath,
      args: [agent],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    },
  ]),
);

const text = () => (existsSync(received) ? readFileSync(received, 'utf8') : '');
const typed = (message) => text().split(message).length - 1;
const entered = (message) => text().includes(`${message}\r`);
const post = (page, message) => page.evaluate((m) => window.agentDeck.post(m), message);
const arm = (page, sessionId, message, delayMs) =>
  post(page, {
    type: 'timer:set',
    schedule: { sessionId, message, trigger: { kind: 'in', delayMs } },
  });

await runScenario(
  'timed-message-engine-restart',
  async ({ page, log }) => {
    await page.evaluate(() => {
      window.__open = [];
      window.agentDeck.subscribe((m) => {
        if (m.type === 'mcp:state') window.__open = m.state.requests.open;
      });
    });
    const asked = async () =>
      (await page.evaluate(() => window.__open)).filter((r) =>
        r.title.startsWith('Maybe not delivered'),
      );
    const sid = await openSession(page, { path: workFolder(), agentId });
    assert(await pollUntil(() => existsSync(received), 30_000), 'the agent never started');

    phase('a normal restart waits for the message under way');
    await arm(page, sid, 'first-message', 500);
    assert(await pollUntil(() => typed('first-message') === 1, 20_000, 50), 'it was never typed');
    assert(!entered('first-message'), 'it was entered before the engine could be stopped');
    await arm(page, sid, 'second-message', 500);
    const before = await enginePid(userDataDir);
    await restartEngine(userDataDir);
    assert(entered('first-message'), 'the engine stopped without finishing the message');
    assert(typed('second-message') === 0, 'a message started while the engine was stopping');
    assert(await pollUntil(() => entered('second-message'), 60_000), 'the next one never came');
    assert((await enginePid(userDataDir)) !== before, 'the engine did not restart');
    assert(typed('first-message') === 1, 'the first message was typed twice');
    assert(typed('second-message') === 1, 'the second message was typed twice');
    assert((await asked()).length === 0, 'the bell asked about a message that arrived');
    log('one copy of each after a normal restart ✓');

    phase('a killed engine never types it again by itself');
    await arm(page, sid, 'third-message', 500);
    assert(await pollUntil(() => typed('third-message') === 1, 20_000, 50), 'it was never typed');
    assert(!entered('third-message'), 'it was entered before the engine could be killed');
    process.kill(await enginePid(userDataDir), 'SIGKILL');
    assert(await pollUntil(async () => (await asked()).length === 1, 60_000), 'nobody was asked');
    const again = await pollUntil(() => typed('third-message') > 1, 8_000);
    assert(!again, 'the message was typed again without being asked for');

    phase('Send again');
    const [request] = await asked();
    assert(request.body === 'third-message', `it asks about ${JSON.stringify(request)}`);
    await post(page, {
      type: 'mcp:requestAnswer',
      requestId: request.id,
      answer: { outcome: 'chosen', values: ['Send again'] },
    });
    assert(await pollUntil(() => entered('third-message'), 30_000), 'it was not sent again');
    assert(await pollUntil(async () => (await asked()).length === 0, 15_000), 'it still asks');
    assert(typed('third-message') === 2, `typed ${typed('third-message')} times`);
    log('asked once, sent again once ✓');
  },
  { userDataDir },
);
