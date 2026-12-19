import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog } from './harness.mjs';
import { ECHO_AGENT, startServer } from './net-helpers.mjs';

const log = makeLog('scrollback-checkpoint');
let server;
let exitCode = 0;
try {
  server = await startServer('scrollback-checkpoint');
  const { sessionId } = await server.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: server.work,
  });
  const started = await server.c2.call('sessions.start', { sessionId });
  assert(started.ok, 'fixture terminal did not start');

  const output = async (marker) => {
    const { c2 } = server;
    c2.notify('term.input', { sessionId, generation: started.generation, data: `${marker}\r` });
    assert(
      await until(
        () =>
          c2.events.some(
            (event) =>
              event.type === 'sessions.changed' &&
              event.data.sessions.some(
                (session) =>
                  session.id === sessionId && session.lastLine.includes(`ECHO:${marker}`),
              ),
          ),
        15_000,
      ),
      'server did not receive fixture output',
    );
  };
  const saved = async () =>
    JSON.parse(await readFile(join(server.userData, `scrollback-${sessionId}.json`), 'utf8'))
      .segments.map(({ data }) => data)
      .join('');

  await output('before-update');
  await server.restart(async () => {
    assert(
      (await saved()).includes('ECHO:before-update'),
      'update handover dropped received output',
    );
  }, 'update');

  await output('before-clean-stop');
  await server.c2.call('server.stopAll', {});
  const final = await saved();
  assert(final.includes('ECHO:before-update'), 'clean stop dropped earlier scrollback');
  assert(final.includes('ECHO:before-clean-stop'), 'clean stop dropped received output');
  log('update handover and clean stop both saved the ring');
} catch (error) {
  console.error(error);
  exitCode = error?.name === 'AssertionError' ? 1 : 2;
} finally {
  await server?.stop();
}
await finishScenario(exitCode);
