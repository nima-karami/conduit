/** A new agent's first task (`openRepo.firstMessage`): it arrives once, and only at a ready prompt. */
import { assert, fixtureMkdtemp, runScenario } from '../../harness.mjs';
import {
  FAKE_AGENT_ID,
  keys,
  notices,
  records,
  sessions,
  setMessaging,
  sleep,
  startupAgentProfile,
  tapMcp,
  until,
} from '../../helpers/conduit-mcp-helpers.mjs';

const TASK = 'Do the first task';

await runScenario(
  'first-message',
  async ({ page, log }) => {
    await tapMcp(page);
    const path = fixtureMkdtemp('conduit-first-message-');
    let requestId = 9_000;
    const open = (agentId, firstMessage) =>
      page.evaluate(
        (m) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('no openRepo:result')), 20_000);
            const off = window.agentDeck.subscribe((r) => {
              if (r.type !== 'openRepo:result' || r.requestId !== m.requestId) return;
              clearTimeout(timer);
              off();
              resolve(r);
            });
            window.agentDeck.post({ type: 'openRepo', ...m });
          }),
        { path, agentId, firstMessage, requestId: ++requestId },
      );
    const received = (id) =>
      records(id, 'INBOX')
        .flatMap((r) => r.result.messages ?? [])
        .filter((m) => m.body.includes(TASK));

    const ready = await open(FAKE_AGENT_ID, TASK);
    assert(ready.sessionId && !ready.messageError, `opened: ${JSON.stringify(ready)}`);
    assert(await until(() => received(ready.sessionId).length > 0, 40_000), 'the task never came');
    log('a ready agent got its task');

    const waiting = await open('e2e-fake-startup', TASK);
    await sleep(6_000);
    assert(received(waiting.sessionId).length === 0, 'the task came before the prompt was ready');
    assert(notices(waiting.sessionId).length === 0, 'a notice was typed into the startup prompt');
    await keys(page, waiting.sessionId, '1\r');
    assert(
      await until(() => received(waiting.sessionId).length > 0, 40_000),
      'no task after approval',
    );
    await sleep(3_000);
    for (const id of [ready.sessionId, waiting.sessionId])
      assert(received(id).length === 1, `the task came ${received(id).length} times`);
    log('a blocked agent got it once, after its prompt');

    const count = (await sessions(page)).length;
    const shell = process.platform === 'win32' ? 'shell:cmd' : 'shell:bash';
    assert((await open(shell, TASK)).error === 'messaging-off', 'a shell took a task');
    assert((await open(FAKE_AGENT_ID, '')).error === 'message-invalid', 'an empty task was taken');
    const long = await open(FAKE_AGENT_ID, 'x'.repeat(16_001));
    assert(long.error === 'message-invalid', 'a task over the limit was taken');
    await setMessaging(page, false);
    assert((await open(FAKE_AGENT_ID, TASK)).error === 'messaging-off', 'taken with messaging off');
    assert((await sessions(page)).length === count, 'a refused task still opened an agent');
    log('refusals open nothing');
  },
  { userDataDir: startupAgentProfile('first-message') },
);
