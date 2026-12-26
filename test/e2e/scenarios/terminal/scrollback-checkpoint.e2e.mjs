import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assert, finishScenario, makeLog } from '../../harness.mjs';
import { until } from '../../helpers/conduit-mcp-helpers.mjs';
import { ECHO_AGENT, startServer } from '../../helpers/net-helpers.mjs';

const log = makeLog('scrollback-checkpoint');
let server;
let exitCode = 0;
try {
  server = await startServer('scrollback-checkpoint');
  const { sessionId } = await server.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: server.work,
  });
  server.c2.notify('term.resize', { sessionId, cols: 100, rows: 30 });
  const started = await server.c2.call('sessions.start', { sessionId });
  assert(started.ok && 'generation' in started, 'fixture terminal did not start');

  const output = async (marker) => {
    const { c2 } = server;
    const send = (data) =>
      c2.notify('term.input', { sessionId, generation: started.generation, data });
    const sawLine = (line) =>
      c2.events.some(
        (event) =>
          event.type === 'sessions.changed' &&
          event.data.sessions.some(
            (session) => session.id === sessionId && session.lastLine.includes(line),
          ),
      );
    // Starting and readopting return before the active attach's first paint has finished.
    assert(
      await until(
        () => {
          if (sawLine('SIZE:')) return true;
          send('size\r');
          return false;
        },
        15_000,
        250,
      ),
      'fixture terminal did not respond to the readiness probe',
    );
    send(`${marker}\r`);
    assert(
      await until(() => sawLine(`ECHO:${marker}`), 15_000),
      `server did not receive fixture output for ${marker}`,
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
