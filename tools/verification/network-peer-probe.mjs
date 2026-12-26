import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { loadPlaywright } from '../../test/e2e/load-playwright.mjs';

// The peer in a real browser: its WebSocket, its WebCrypto, its cookie and its origin rules. Node has others.
const root = fileURLToPath(new URL('../../', import.meta.url));
const MEGABYTES = 20;

const page = `
import { connectNetworkPeer } from './packages/protocol/network/connect-peer.ts';
import { createCloudCaller } from './packages/protocol/network/cloud-caller.ts';
import { signRegistration } from './packages/protocol/network/verify.ts';
export { connectNetworkPeer, createCloudCaller, signRegistration };`;

async function main() {
  await mkdir(join(root, '.autoloop'), { recursive: true });
  // Inside the repository, so the bundle finds the installed packages.
  const scratch = await mkdtemp(join(root, '.autoloop', 'peer-probe-'));
  let browser;
  let cloud;
  try {
    const cloudFile = join(scratch, 'test-cloud.mjs');
    const [browserBundle] = await Promise.all([
      build({
        stdin: { contents: page, resolveDir: root },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
        globalName: 'probe',
      }),
      build({
        entryPoints: [join(root, 'packages/test-support/network/test-cloud.ts')],
        bundle: true,
        outfile: cloudFile,
        platform: 'node',
        format: 'esm',
        external: ['aedes', 'aedes-persistence', 'jose', 'mqtt', 'ws', 'zod'],
      }),
    ]);
    const { createTestCloud } = await import(pathToFileURL(cloudFile).href);
    cloud = await createTestCloud();
    const ana = cloud.person('Ana');
    const engine = await cloud.device(ana.id, 'engine');
    const host = cloud.connect(engine);
    const got = [];
    const callers = [];
    host.accept((from, channel) => {
      callers.push(from);
      channel.onMessage(async (body) => {
        got.push(body);
        if (body === 'hello') await channel.send('hi');
      });
    });

    browser = await loadPlaywright().chromium.launch({ headless: true });
    const context = await browser.newContext();
    const [name, value] = cloud.signIn(ana.id).split('=');
    await context.addCookies([{ name, value, url: cloud.origin }]);
    const tab = await context.newPage();
    const faults = [];
    tab.on('pageerror', (error) => faults.push(error.message));
    // A page the Cloud itself served: Chromium lets no other one open a socket to this computer.
    await tab.goto(`${cloud.origin}/v2/health`);
    // What a page must allow for the peer. mqtt.js keeps time in a worker it makes from a blob, because
    // browsers hold back the timers of a hidden tab.
    await tab.evaluate((policy) => {
      const meta = document.createElement('meta');
      meta.httpEquiv = 'Content-Security-Policy';
      meta.content = policy;
      document.head.append(meta);
    }, "worker-src blob:; connect-src 'self'");
    await tab.addScriptTag({ content: browserBundle.outputFiles[0].text });

    const device = await tab.evaluate(async () => {
      const { connectNetworkPeer, createCloudCaller, signRegistration } = globalThis.probe;
      const { origin } = location;
      const need = (result) => {
        if (!result.ok) throw new Error(result.error);
        return result.value;
      };
      const make = async (algorithm, usages) => {
        const pair = await crypto.subtle.generateKey(
          { name: algorithm, namedCurve: 'P-256' },
          false,
          usages,
        );
        const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
        return { key: pair.privateKey, jwk: { kty, crv, x, y } };
      };
      const [sign, encrypt] = await Promise.all([
        make('ECDSA', ['sign', 'verify']),
        make('ECDH', ['deriveBits']),
      ]);
      const cloud = createCloudCaller({ origin, token: async () => null });
      const keys = need(await cloud.call('GET keys'));
      const proof = await signRegistration(
        { signKey: sign.key, encrypt: encrypt.jwk },
        origin,
        Date.now(),
      );
      const { certificate } = need(
        await cloud.call('POST devices', {
          body: {
            sign: sign.jwk,
            encrypt: encrypt.jwk,
            proof,
            name: 'Browser',
            system: null,
            version: '1',
          },
        }),
      );
      const id = JSON.parse(
        atob(certificate.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')),
      ).sub;
      globalThis.peer = connectNetworkPeer({
        origin,
        keys: { id, signKey: sign.key, decryptKey: encrypt.key },
        certificate: async () => certificate,
        cloudKeys: async () => keys,
      });
      globalThis.connected = (wanted) =>
        new Promise((resolve) => {
          const { peer } = globalThis;
          const check = () => {
            if ((peer.state() === 'online') === wanted) resolve();
          };
          peer.onState(check);
          check();
        });
      return id;
    });

    const talk = () =>
      tab.evaluate(async (to) => {
        await globalThis.connected(true);
        const channel = await globalThis.peer.open(to, 'terminal', 'abc');
        globalThis.channel = channel;
        globalThis.ending = new Promise((resolve) => channel.onClose(resolve));
        const answer = new Promise((resolve) => channel.onMessage(resolve));
        await channel.send('hello');
        return answer;
      }, engine.id);
    assert.equal(await talk(), 'hi');
    assert.equal(callers[0].sub, device);
    assert.equal(callers[0].person, ana.id);
    assert.equal(tab.workers().length, 1, 'The keepalive timer must run in a worker');
    console.log('connect, with the timer in a worker: ok');

    const megabyte = 'terminal output 0123456789 \u001b[0m\r\n'
      .repeat(30_000)
      .slice(0, 1024 * 1024);
    async function measure(name, sendAll) {
      const speeds = [];
      for (let run = 0; run < 3; run++) {
        got.length = 0;
        speeds.push((MEGABYTES * 1000) / (await sendAll()));
        assert.equal(got.length, MEGABYTES);
        assert(got.every((body) => body === megabyte));
      }
      // Printed, not judged: other work on the computer slows it.
      console.log(
        `${name}, ${MEGABYTES} MB three times: ${speeds.map((s) => s.toFixed(1)).join(', ')} MB/s`,
      );
    }
    await measure('browser to engine', () =>
      tab.evaluate(
        async ({ body, count }) => {
          const start = performance.now();
          await Promise.all(Array.from({ length: count }, () => globalThis.channel.send(body)));
          return performance.now() - start;
        },
        { body: megabyte, count: MEGABYTES },
      ),
    );
    const laptop = cloud.connect(await cloud.device(ana.id, 'client'));
    const direct = await laptop.open(engine.id, 'terminal', 'abc');
    await measure('Node to engine', async () => {
      const start = performance.now();
      await Promise.all(Array.from({ length: MEGABYTES }, () => direct.send(megabyte)));
      return performance.now() - start;
    });
    await laptop.close();

    cloud.goOffline(device);
    assert.equal(await tab.evaluate(() => globalThis.ending), 'machine_offline');
    await tab.evaluate(() => globalThis.connected(false));
    cloud.goOnline(device);
    assert.equal(await talk(), 'hi');
    assert.equal(callers.length, 3);
    console.log('drop and return: ok');

    await tab.evaluate(() => globalThis.peer.close());
    assert.deepEqual(faults, []);
  } finally {
    await browser?.close();
    await cloud?.close();
    await rm(scratch, { recursive: true, force: true });
  }
}
const limit = setTimeout(() => {
  console.error('The peer probe took longer than 90 seconds');
  process.exit(1);
}, 90_000);
await main();
clearTimeout(limit);
