/** Stop and Rename are answered to whoever asked, also when they are refused. */

import { assert, closeApp, openSession, runScenario } from '../../harness.mjs';
import { sampleProject } from '../../helpers/sample-project.mjs';

const project = sampleProject();

runScenario('stop-rename-answers', async ({ app, page, log }) => {
  const id = await openSession(page, { path: project });
  const ask = (message) =>
    page.evaluate(
      (sent) =>
        new Promise((resolve, reject) => {
          const requestId = Math.floor(Math.random() * 1e9);
          const late = setTimeout(() => reject(new Error(`no answer to ${sent.type}`)), 10_000);
          const stop = window.agentDeck.subscribe((m) => {
            if (m.type !== 'session:opResult' || m.requestId !== requestId) return;
            clearTimeout(late);
            stop();
            resolve({ ok: m.ok, reason: m.reason });
          });
          window.agentDeck.post({ ...sent, requestId });
        }),
      message,
    );

  const refused = await ask({ type: 'rename', id: 'gone', name: 'Refund tests' });
  log(`rename of a missing agent: ${JSON.stringify(refused)}`);
  assert(!refused.ok && refused.reason === 'unknown-session', 'a refused Rename says why');

  assert((await ask({ type: 'rename', id, name: 'Refund tests' })).ok, 'Rename is confirmed');
  await page.waitForFunction(
    (sid) => window.__sessions.find((s) => s.id === sid)?.name === 'Refund tests',
    id,
  );

  assert((await ask({ type: 'kill', id })).ok, 'Stop is confirmed');
  await page.waitForFunction((sid) => !window.__sessions.some((s) => s.id === sid), id);

  await closeApp(app, page);
});
