import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { finishScenario, pollUntil } from '../../harness.mjs';
import { ECHO_AGENT } from '../../helpers/net-helpers.mjs';
import { drop, title } from '../../helpers/remote-terminal-drop.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { webCloud } from '../../helpers/web-account.mjs';

async function paste({ page, peer, directory }) {
  const { sessionId } = await peer.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: peer.work,
    name: title,
  });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((row) => row.session === sessionId),
      30000,
    ),
  );
  const desktop = await drop(page, 'Desktop');
  await peer.c2.call('sessions.remove', { sessionId });
  assert(
    await pollUntil(() => desktop.every((path) => !existsSync(path)), 15000),
    'Staged files survived session removal',
  );
}

let code = 0;
try {
  await twoEngines('remote-image-paste', paste, { createCloud: webCloud });
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
