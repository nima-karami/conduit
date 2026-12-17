import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_VERSION } from './auto-resume-helpers.mjs';
import { c2Auth } from './c2-auth.mjs';
import { C2 } from './c2-peer.mjs';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, pollUntil, REPO } from './harness.mjs';
import { SERVER_PROTOCOL_GENERATION, teardownNames } from './harness-server-teardown.mjs';
import { linkView, networkState } from './net-helpers.mjs';

/** The launched app's own server over C2, with the same hello as asks-no-window.e2e.mjs. */
export async function appServerClient(userDataDir) {
  const { serverEndpoint } = teardownNames(userDataDir, process.platform, tmpdir());
  let c2 = null;
  const ok = await pollUntil(
    async () => {
      try {
        c2 = await C2.open(serverEndpoint);
        await c2.call('hello', {
          appVersion: APP_VERSION,
          generation: SERVER_PROTOCOL_GENERATION,
          auth: c2Auth(userDataDir),
        });
        return true;
      } catch {
        c2?.close();
        c2 = null;
        return false;
      }
    },
    30_000,
    250,
  );
  assert(ok && c2, 'the app server pipe never accepted a hello');
  return c2;
}

/**
 * The app adds server B over fake-ssh (CONDUIT_SSH_PATH and the args prefix must already point at
 * fake-ssh) and waits for the link to be up. Returns both machine ids and B's name as the app shows it.
 */
export async function addSshMachine(appC2, b, waitMs) {
  const added = await appC2.call('link.sshAdd', {
    ssh: {
      target: 'fake',
      node: process.execPath,
      mainJs: join(REPO, 'out', 'server', 'main.js'),
      userData: b.userData,
    },
  });
  const bId = (await networkState(b)).machineId;
  assert(added?.ok === true && added.machineId === bId, `link.sshAdd: ${JSON.stringify(added)}`);
  assert(
    await until(async () => {
      const view = await linkView(appC2, bId);
      return view?.state === 'up' && view.transport === 'ssh';
    }, waitMs),
    'A never reached B up over ssh',
  );
  const aState = await networkState({ c2: appC2 });
  const bName = aState.machines.find((m) => m.machine_id === bId)?.machine;
  assert(typeof bName === 'string', `no machine name for ${bId} in link.list`);
  return { aId: aState.machineId, bId, bName };
}
