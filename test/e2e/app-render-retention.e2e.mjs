/**
 * app-render-retention — App must let go of old host snapshots. Two memoized callbacks made in
 * different App renders used to keep each other's renders alive, with every `mcp:state` and
 * `network:state` those renders had read (webview/use-stable-callback.ts). One message type alone
 * never showed it; two arriving in turn did. So this sends changed copies of the app's own
 * messages in turn, each with a known weight, and counts how many outlive a forced collection.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, openSession, pollUntil, runScenario } from './harness.mjs';

const ROUNDS = 30;
const WEIGHT = 256 * 1024;
// The current and previous render of each type, plus the heap's own noise; a chain keeps them all.
const MAX_KEPT = 10;
const WARMUP_ROUNDS = 10;
const TYPES = ['state', 'network:state', 'mcp:state'];
const MIXES = [
  ['network:state', 'mcp:state'],
  ['state', 'network:state'],
  ['state', 'mcp:state'],
  ['state', 'network:state', 'mcp:state'],
];

runScenario('app-render-retention', async ({ app, page, log }) => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-retention-'));
  await openSession(page, { path: root.replace(/\\/g, '/') });
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    const send = wc.send.bind(wc);
    const last = {};
    wc.send = (channel, msg, ...rest) => {
      if (msg?.type) last[msg.type] = structuredClone(msg);
      return send(channel, msg, ...rest);
    };
    globalThis.__seen = () => Object.keys(last);
    globalThis.__replay = (type, i, weight) => {
      const msg = structuredClone(last[type]);
      const weighted = type === 'state' ? msg : msg.state;
      weighted.ballast = String(i).padEnd(weight, '.');
      if (type === 'state' && msg.sessions[0]) msg.sessions[0].lastActiveAt = Date.now() + i;
      send('to-webview', msg);
    };
  });
  // Counts each weighted message once React has had its turn to render it: React's own task is
  // queued while the message is delivered, so a task queued after that runs behind it. Not an
  // animation frame, which a hidden window gets about once a second.
  await page.evaluate(() => {
    window.__rendered = 0;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data: turnsLeft }) => {
      if (turnsLeft > 0) port2.postMessage(turnsLeft - 1);
      else window.__rendered += 1;
    };
    window.agentDeck.subscribe((m) => {
      if (m.ballast || m.state?.ballast) port2.postMessage(2);
    });
  });
  await page.evaluate(() => {
    for (const type of ['ready', 'network:get']) window.agentDeck.post({ type });
  });
  const unseen = async () => {
    const seen = await app.evaluate(() => globalThis.__seen());
    return TYPES.filter((type) => !seen.includes(type));
  };
  assert(
    await pollUntil(async () => (await unseen()).length === 0, 20000),
    `the app never sent ${(await unseen()).join(', ')}`,
  );

  const cdp = await app.context().newCDPSession(page);
  let sent = 0;
  const send = async (types, rounds) => {
    for (let i = 0; i < rounds; i++) {
      for (const type of types) {
        await app.evaluate((_e, [t, n, w]) => globalThis.__replay(t, n, w), [type, i, WEIGHT]);
        // A render per message: two in one render would remake both callbacks together.
        sent += 1;
        await page.waitForFunction((n) => window.__rendered >= n, sent, {
          polling: 5,
          timeout: 10000,
        });
      }
    }
  };
  const heldBytes = async () => {
    for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Runtime.getHeapUsage')).usedSize;
  };

  // Startup still loads chunks and fonts after the session opens, and a baseline taken before that
  // ends would count it as kept. So: warm up until a round of every type adds next to nothing. A
  // leaking build never settles; it goes on to fail below, with numbers.
  let settled = await heldBytes();
  for (let round = 0; round < WARMUP_ROUNDS; round++) {
    await send(TYPES, 5);
    const now = await heldBytes();
    const grew = (now - settled) / WEIGHT;
    settled = now;
    if (round > 0 && grew < 1) break;
  }

  const failures = [];
  for (const types of MIXES) {
    await send(types, 5);
    const before = await heldBytes();
    await send(types, ROUNDS);
    const kept = ((await heldBytes()) - before) / WEIGHT;
    const line = `${types.join(' + ')}: ${kept.toFixed(1)} of ${ROUNDS * types.length} kept`;
    log(line);
    if (kept > MAX_KEPT) failures.push(line);
  }
  await cdp.detach();
  assert(failures.length === 0, `old snapshots outlive a collection: ${failures.join('; ')}`);
});
