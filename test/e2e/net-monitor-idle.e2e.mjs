import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog } from './harness.mjs';
import { ECHO_AGENT, linkView, pairServers, startServerPair } from './net-helpers.mjs';

const log = makeLog('net-monitor-idle');

function received({ c2 }, machineId) {
  const sequences = new Set();
  let mcp = 0;
  for (const event of c2.events) {
    if (event.type === 'network.changed') {
      const snapshot = event.data.links.find((link) => link.machineId === machineId)?.snapshot;
      if (snapshot) sequences.add(snapshot.seq);
    } else if (event.type === 'ui.post' && event.data.message.type === 'mcp:state') {
      mcp++;
    }
  }
  return { snapshots: sequences.size, mcp };
}

let pair;
let exitCode = 0;
try {
  pair = await startServerPair();
  const { a, b } = pair;
  const { aId, bId } = await pairServers(a, b);
  await a.c2.call('sessions.create', { agentId: ECHO_AGENT, home: a.work });
  await b.c2.call('sessions.create', { agentId: ECHO_AGENT, home: b.work });
  assert(
    await until(async () => {
      const [viewA, viewB] = await Promise.all([linkView(a.c2, bId), linkView(b.c2, aId)]);
      return viewA?.snapshot?.sessions.length === 1 && viewB?.snapshot?.sessions.length === 1;
    }, 10_000),
    'both peers received the initial session change',
  );

  const counts = () => [received(a, bId), received(b, aId)];
  const initial = counts();
  const started = performance.now();
  let last = initial;
  let lastChanged = started;
  const settled = await until(() => {
    const next = counts();
    if (
      next.some(({ snapshots, mcp }, i) => snapshots !== last[i].snapshots || mcp !== last[i].mcp)
    ) {
      last = next;
      lastChanged = performance.now();
    }
    return performance.now() - lastChanged >= 2_000;
  }, 8_000);
  log(
    `Settlement ${Math.round(performance.now() - started)} ms; ${JSON.stringify(
      last.map(({ snapshots, mcp }, i) => ({
        snapshots: snapshots - initial[i].snapshots,
        mcp: mcp - initial[i].mcp,
      })),
    )}`,
  );
  assert(settled, 'idle peers kept exchanging monitor snapshots and MCP state');

  const idleBroadcast = await until(
    () =>
      counts().some(
        ({ snapshots, mcp }, i) => snapshots !== last[i].snapshots || mcp !== last[i].mcp,
      ),
    11_000,
  );
  assert(!idleBroadcast, 'a stable link emitted a monitor or MCP broadcast while idle');

  const { sessionId } = await b.c2.call('sessions.create', {
    agentId: ECHO_AGENT,
    home: b.work,
    name: 'New session on B',
  });
  assert(sessionId, 'B did not create a session');
  assert(
    await until(
      async () =>
        (await linkView(a.c2, bId))?.snapshot?.sessions.some(
          (session) => session.sessionId === sessionId,
        ),
      5_000,
    ),
    'A did not receive the real session change',
  );
  const echoed = await until(() => {
    const [nextA, nextB] = counts();
    return (
      nextA.snapshots > last[0].snapshots + 1 ||
      nextB.snapshots > last[1].snapshots ||
      nextA.mcp > last[0].mcp + 1
    );
  }, 2_000);
  const [afterA] = counts();
  assert(!echoed, 'a real change caused additional monitor or MCP broadcasts');
  assert(afterA.snapshots === last[0].snapshots + 1, 'expected exactly one monitor update on A');
} catch (error) {
  console.error(error);
  exitCode = error?.name === 'AssertionError' ? 1 : 2;
} finally {
  await pair?.stopAll();
}
await finishScenario(exitCode);
