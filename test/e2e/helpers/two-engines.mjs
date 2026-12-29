import assert from 'node:assert/strict';
import { chmodSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';
import {
  captureFailure,
  cleanupProfiles,
  closeApp,
  evaluateMain,
  launchApp,
  phase,
  pollUntil,
  probeProfile,
  REPO,
  stopServer,
} from '../harness.mjs';
import { patchMain } from '../main-process-patch.mjs';
import { isolatedHome } from './conduit-mcp-helpers.mjs';
import { ECHO_AGENT, startServer } from './net-helpers.mjs';
import { installSignInBrowser } from './sign-in-browser.mjs';
import { still } from './still.mjs';

const wait = 30000;
async function localCloud(dir) {
  const outfile = join(dir, 'test-cloud.cjs');
  await build({
    entryPoints: [join(REPO, 'test/e2e/helpers/network-fixture.ts')],
    platform: 'node',
    format: 'cjs',
    outfile,
    bundle: true,
  });
  return createRequire(import.meta.url)(outfile);
}
function checked(result, operation) {
  if (!result?.ok) throw Error(`${operation} failed (${result?.error ?? 'missing reply'})`);
  return result.value;
}
async function signIn({ app, page }, cloud, browser) {
  const invoke = async (request) =>
    checked(await page.evaluate((r) => window.agentDeck.network.invoke(r), request), request.op);
  const status = () => invoke({ op: 'status' });
  const before = await status();
  assert.equal(before.origin, cloud.origin);
  assert.equal(before.state, 'signed-out');
  await patchMain(app, installSignInBrowser, cloud.origin);
  let id;
  try {
    await invoke({ op: 'start' });
  } finally {
    id = await evaluateMain(app, () => globalThis.__conduitSignIn.restore());
  }
  assert(id, 'Desktop did not open its sign-in page');
  const { code } = await browser.approve(`desktop/${id}/approve`);
  await invoke({ op: 'code', code });
  const signed = await pollUntil(async () => {
    const state = await status();
    if (state.failure) throw Error(`Desktop sign-in failed: ${state.failure}`);
    return state.state === 'signed-in' && state.connection === 'online' && state.machine;
  }, wait);
  assert(signed, 'Desktop did not sign in with its local Engine');
  return {
    local: signed,
    directory: () => invoke({ op: 'cloud', route: 'GET directory', request: {} }),
    call: (route, request) => invoke({ op: 'cloud', route, request }),
  };
}

// The browser owns both approvals. Desktop IPC cannot approve a device.
function accountBrowser(cloud, owner) {
  const cookie = cloud.signIn(owner.id);
  async function request(path, method) {
    const response = await fetch(`${cloud.origin}/v2/${path}`, {
      method,
      headers: { cookie, origin: cloud.origin, 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(wait),
    });
    return checked(await response.json(), method === 'GET' ? 'read directory' : 'browser approval');
  }
  const approve = (path) => request(path, 'POST');
  return {
    approve,
    directory: () => request('directory', 'GET'),
    async join(server) {
      // On a slow computer an engine may still be checking who can read its files.
      const ready = await pollUntil(
        async () => (await server.c2.call('network.state', {})).value?.state === 'signed_out',
        wait,
      );
      assert(ready, 'The Engine could not read its sign-in');
      const { code } = checked(
        await server.c2.call('network.join', { origin: cloud.origin }),
        'join',
      );
      const { machine } = await approve(`join/${encodeURIComponent(code)}/connect`);
      return machine;
    },
  };
}

// Check the actual production entry bundles, including the isolated preload.
function assertNoTestSignIn() {
  for (const file of ['main.js', 'server/main.js', 'preload.js', 'webview.js']) {
    const code = readFileSync(join(REPO, 'out', file), 'utf8');
    assert(
      !/__conduitSignIn|conduit-test=|installSignInBrowser|createTestCloud/.test(code),
      `Test sign-in code in ${file}`,
    );
  }
}

// Use the installed app's own sign-in and device join. The only stand-ins are
// the loopback Cloud and the external account confirmation window.
export function twoEngines(label, run, options = {}) {
  return withEngines(label, run, true, options);
}
export function twoEngineDirectory(label, run, options = {}) {
  return withEngines(label, run, false, options);
}
async function withEngines(
  label,
  run,
  desktop,
  {
    prepareHome,
    engineDirectory,
    createCloud,
    cloudOptions,
    prepareDesktop,
    appDirectory,
    peerAgents = [],
    thirdName,
  },
) {
  assertNoTestSignIn();
  const { userDataDir } = probeProfile(label);
  const { env } = isolatedHome(userDataDir);
  const home = join(userDataDir, 'other-machine');
  const other = isolatedHome(home);
  let cloud, peer, third, launched, first, guestApp;
  try {
    prepareHome?.(other.homeDir, other.env);
    const fixture = createCloud ? null : await localCloud(userDataDir);
    cloud = await (createCloud ? createCloud(userDataDir) : fixture.createTestCloud(cloudOptions));
    const owner = await cloud.person('Owner');
    const common = {
      CONDUIT_CLOUD_ORIGIN: cloud.origin,
      CONDUIT_E2E: '1',
    };
    phase('start the second Engine in a private profile');
    const start = (label, homeEnv) =>
      startServer(label, {
        engineDirectory: label === 'second' ? engineDirectory : undefined,
        serverEnv: { ...homeEnv, ...common },
        configure({ userData }) {
          chmodSync(userData, 0o700);
          return { agents: label === 'second' ? peerAgents : [], env: {} };
        },
      });
    peer = await start('second', other.env);
    const bName = 'Second computer';
    checked(await peer.c2.call('machine.change', { set: 'name', to: bName }), 'name second Engine');
    const browser = accountBrowser(cloud, owner);
    let local, directory;
    if (desktop) {
      phase('sign in Desktop and its Engine');
      prepareDesktop?.(userDataDir);
      launched = await launchApp({
        userDataDir,
        env: { ...env, ...common },
        appDirectory,
      });
      launched.page.setDefaultTimeout(wait);
      await still(launched.page);
      ({ local, directory } = await signIn(launched, cloud, browser));
    } else {
      phase('enroll the first standalone Engine');
      first = await start('first', env);
      local = await browser.join(first);
      directory = browser.directory;
    }
    phase('connect the second Engine and wait for both heartbeats');
    const remote = await browser.join(peer);
    assert.notEqual(local, remote);
    const ready = await pollUntil(async () => {
      const { machines } = await directory();
      return [local, remote].every((id) =>
        machines.some((m) => m.id === id && m.owner === owner.id && m.online),
      );
    }, wait);
    assert(ready, 'The signed-in client did not see both Engines online');
    async function openGuest() {
      assert(!guestApp, 'A guest is already signed in');
      const person = await cloud.person('Sam');
      const guest = probeProfile(`${label}-guest`);
      const isolated = isolatedHome(guest.userDataDir);
      const launchGuest = async () => {
        guestApp = await launchApp({
          userDataDir: guest.userDataDir,
          env: { ...isolated.env, ...common },
        });
        guestApp.page.setDefaultTimeout(wait);
        await still(guestApp.page);
      };
      await launchGuest();
      const signed = await signIn(guestApp, cloud, accountBrowser(cloud, person));
      assert.equal((await signed.directory()).me, person.id);
      // Quits and reopens the same profile; the sign-in is whatever the app kept.
      async function restart() {
        await closeApp(guestApp.app);
        await launchGuest();
        return { page: guestApp.page, app: guestApp.app };
      }
      return {
        ...signed,
        page: guestApp.page,
        app: guestApp.app,
        person,
        restart,
        userData: guest.userDataDir,
      };
    }
    async function joinThird() {
      third = await start('third', isolatedHome(join(userDataDir, 'third-machine')).env);
      checked(await third.c2.call('machine.change', { set: 'name', to: thirdName }), 'name third');
      const id = await browser.join(third);
      const online = async () => (await directory()).machines.some((m) => m.id === id && m.online);
      assert(await pollUntil(online, wait), 'The third Engine never came online');
      return { peer: third, id };
    }
    /** Quits the Desktop and its Engine and starts both again, as after the computer restarted. */
    async function restartDesktop() {
      await closeApp(launched.app);
      await stopServer(launched.app);
      launched = await launchApp({
        userDataDir,
        env: { ...env, ...common },
        appDirectory,
      });
      launched.page.setDefaultTimeout(wait);
      await still(launched.page);
      return { page: launched.page, app: launched.app };
    }
    await run({
      openGuest,
      restartDesktop: desktop ? restartDesktop : undefined,
      joinThird: thirdName && joinThird,
      publishHistory: fixture && ((sessions) => fixture.publishHistory(cloud, owner.id, sessions)),
      page: launched?.page,
      app: launched?.app,
      first,
      peer,
      local,
      remote,
      cloud,
      owner,
      directory,
      bName,
      home: other.homeDir,
    });
  } catch (error) {
    // A cleanup that also fails replaces this error, so say it first.
    console.error(error);
    // The cleanup deletes the second Engine's profile, and its log holds what it refused and why.
    if (peer) printEngineLog(label, peer.userData);
    if (launched) await captureFailure();
    throw error;
  } finally {
    try {
      await cleanupProfiles(
        { app: guestApp },
        { server: peer },
        { server: third },
        { server: first, app: launched },
      );
    } finally {
      await cloud?.close();
      if (!desktop) rmSync(userDataDir, { recursive: true, force: true });
    }
  }
}

function printEngineLog(label, userData) {
  try {
    const lines = readFileSync(join(userData, 'server.log'), 'utf8').trimEnd().split('\n');
    console.error(`[${label}] second Engine's log, last lines:\n${lines.slice(-30).join('\n')}`);
  } catch (error) {
    console.error(`[${label}] no log of the second Engine: ${error.message}`);
  }
}

/** Starts an agent on the second Engine and waits until the Cloud lists it; answers its id. */
export async function publishedAgent({ peer, directory }, { agentId = ECHO_AGENT, name, size }) {
  const { sessionId } = await peer.c2.call('sessions.create', { agentId, home: peer.work, name });
  if (size) peer.c2.notify('term.resize', { sessionId, ...size });
  assert((await peer.c2.call('sessions.start', { sessionId })).ok);
  assert(
    await pollUntil(
      async () => (await directory()).sessions.some((row) => row.session === sessionId),
      30000,
    ),
    'The second Engine did not publish the session',
  );
  return sessionId;
}
