import { createPrivateKey } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog, phase } from './harness.mjs';
import {
  agentRecords,
  callTool,
  LinkProxy,
  linkView,
  networkState,
  pairServers,
  startAgent,
  startServerPair,
} from './net-helpers.mjs';

const log = makeLog('net-monitor');
const WAIT_MS = 15_000;
async function setCapability(server, params) {
  const state = await networkState(server);
  const link = state.links.find((row) => row.machineId === params.machineId);
  assert(link, 'link is present');
  return server.c2.call('link.setCapability', { ...params, expectedToken: link.editToken });
}
async function eventually(what, check) {
  assert(await until(check, WAIT_MS), `timed out waiting for: ${what}`);
}
function dumpServerLog(server) {
  const file = join(server.userData, 'server.log');
  if (existsSync(file))
    log(`${server.label} server.log tail:\n`, readFileSync(file, 'utf8').slice(-8000));
}
function networkFile(server, name) {
  return JSON.parse(readFileSync(join(server.userData, 'network', name), 'utf8'));
}

async function connectLegacyPeer(a, b, aId, bId) {
  const aLink = networkFile(a, 'links.json').links.find((link) => link.machineId === bId);
  const bLink = networkFile(b, 'links.json').links.find((link) => link.machineId === aId);
  const identity = networkFile(b, 'identity.json');
  assert(aLink?.cert && bLink?.cert && identity.ownerKey, 'TLS fixture identities were not paired');
  await b.stop();
  await eventually(
    'B gone before replacing its authenticated wire',
    async () => (await linkView(a.c2, bId))?.state !== 'up',
  );
  const address = (await networkState(a)).listening[0];
  assert(address?.startsWith('127.0.0.1:'), `A listener: ${address}`);
  const socket = connect({
    host: '127.0.0.1',
    port: Number(address.slice(address.lastIndexOf(':') + 1)),
    servername: aId,
    ca: bLink.cert,
    cert: aLink.cert,
    key: createPrivateKey({
      key: Buffer.from(identity.serverKey.privateKey, 'base64'),
      type: 'pkcs8',
      format: 'der',
    }).export({ type: 'pkcs8', format: 'pem' }),
    minVersion: 'TLSv1.3',
  });
  let pending = Buffer.alloc(0);
  let hello;
  let failure;
  socket.on('error', (error) => {
    failure = error;
  });
  const readHello = (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    if (pending.length < 4 || pending.length < pending.readUInt32BE() + 4) return;
    hello = JSON.parse(pending.subarray(4, pending.readUInt32BE() + 4));
    socket.off('data', readHello);
  };
  socket.on('data', readHello);
  try {
    await eventually('A said hello to the replacement over pinned TLS', () => {
      if (failure) throw failure;
      return hello?.t === 'hello';
    });
    const body = Buffer.from(
      JSON.stringify({
        t: 'hello',
        protocol: { ...hello.protocol, minor: 14 },
        machineId: bId,
        serverKey: aLink.serverKey,
        ownerKey: identity.ownerKey.publicKey,
        selfName: 'net-b',
        features: hello.features,
        capabilities: { messaging: true, monitor: false, drive: false },
      }),
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    socket.write(Buffer.concat([length, body]));
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function run() {
  let pair;
  let proxy;
  let legacy;
  try {
    phase('1. pair servers and route the link through a loopback proxy');
    pair = await startServerPair();
    const { a, b } = pair;
    const { aId, bId } = await pairServers(a, b);
    await b.c2.call('link.setAddresses', { machineId: aId, addresses: ['127.0.0.1:1'] });
    await b.restart();
    const listen = (await networkState(b)).listening[0];
    assert(listen?.startsWith('127.0.0.1:'), `B listener: ${listen}`);
    proxy = new LinkProxy({
      host: '127.0.0.1',
      port: Number(listen.slice(listen.lastIndexOf(':') + 1)),
    });
    const address = await proxy.listen();
    await a.c2.call('link.setAddresses', { machineId: bId, addresses: [address] });
    await eventually(
      'link through proxy',
      () => proxy.pairs.size > 0 && linkView(a.c2, bId).then((l) => l?.state === 'up'),
    );

    phase('2. observe an ordinary echo terminal');
    const { sessionId: echo } = await b.c2.call('sessions.create', {
      agentId: 'e2e-echo',
      home: b.work,
    });
    b.c2.notify('term.resize', { sessionId: echo, cols: 100, rows: 30 });
    const started = await b.c2.call('sessions.start', { sessionId: echo });
    assert(started.ok, `echo start: ${JSON.stringify(started)}`);
    await eventually('echo in monitor snapshot without an MCP handle', async () =>
      (await linkView(a.c2, bId))?.snapshot?.sessions.some(
        (s) => s.sessionId === echo && s.handle === null,
      ),
    );
    const view = await a.c2.call('remote.attach', { machineId: bId, sessionId: echo });
    assert(view.firstPaint.includes('E2E-READY'), `first paint: ${JSON.stringify(view)}`);
    b.c2.notify('term.input', { sessionId: echo, generation: started.generation, data: 'hello\r' });
    await eventually('echo output forwarded', () =>
      a.c2.events.some(
        (e) =>
          e.type === 'remote.data' &&
          e.data.viewId === view.viewId &&
          e.data.data.includes('ECHO:hello'),
      ),
    );

    phase('3. freeze, reconnect and repaint');
    proxy.pause();
    proxy.cut();
    await eventually('view frozen', () =>
      a.c2.events.some(
        (e) =>
          e.type === 'remote.state' && e.data.viewId === view.viewId && e.data.state === 'frozen',
      ),
    );
    b.c2.notify('term.input', {
      sessionId: echo,
      generation: started.generation,
      data: 'offline\r',
    });
    proxy.resume();
    await eventually('view resyncs and returns live', () => {
      const states = a.c2.events
        .filter((e) => e.type === 'remote.state' && e.data.viewId === view.viewId)
        .map((e) => e.data.state);
      return states.includes('frozen') && states.includes('resyncing') && states.includes('live');
    });
    await eventually('fresh paint contains the offline output', () =>
      a.c2.events.some(
        (e) =>
          e.type === 'remote.data' &&
          e.data.viewId === view.viewId &&
          e.data.data.includes('ECHO:offline'),
      ),
    );

    phase('4. request summary and remote wait');
    const aa = await startAgent(a);
    const ba = await startAgent(b);
    const question = await callTool(b, ba, 'send_message', {
      to: ['you'],
      kind: 'question',
      subject: 'Monitor question',
      body: 'Please choose',
    });
    assert(question.message_id, `question: ${JSON.stringify(question)}`);
    await eventually('request visible to A', async () =>
      (await linkView(a.c2, bId))?.snapshot?.requests.some(
        (r) => r.type === 'text' && r.summary.includes('asked you a question'),
      ),
    );
    let remote;
    await eventually('B MCP agent listed on A', async () => {
      const listed = await callTool(a, aa, 'list_sessions', {});
      remote = listed.sessions?.find((s) => s.session_id === ba.sessionId && s.machine_id === bId);
      return !!remote;
    });
    const before = agentRecords(a, aa.sessionId, 'CALL').length;
    const waiting = callTool(a, aa, 'wait_sessions', {
      sessions: [remote.address],
      until: ['exited'],
      timeout_s: 15,
    });
    await eventually(
      'remote wait started',
      () => agentRecords(a, aa.sessionId, 'CALL').length > before,
    );
    b.c2.notify('term.input', {
      sessionId: ba.sessionId,
      generation: ba.generation,
      data: 'quit\r',
    });
    const result = await waiting;
    assert(
      result.fired?.some((f) => f.session === remote.address && f.condition === 'exited'),
      `remote wait: ${JSON.stringify(result)}`,
    );

    phase('5. unreachable wait and monitor refusal');
    proxy.pause();
    proxy.cut();
    await eventually('link down', () => linkView(a.c2, bId).then((l) => l?.state === 'down'));
    const unreachable = await callTool(a, aa, 'wait_sessions', {
      sessions: [remote.address],
      until: ['exited'],
    });
    assert(
      unreachable.error?.code === 'peer_unreachable',
      `unreachable wait: ${JSON.stringify(unreachable)}`,
    );
    proxy.resume();
    await eventually('link reconnected', () => linkView(a.c2, bId).then((l) => l?.state === 'up'));
    let fixed = false;
    try {
      await setCapability(b, { machineId: aId, capability: 'monitor', on: false });
    } catch (error) {
      fixed = String(error).includes('refused');
    }
    assert(fixed, 'the local C2 path allowed turning off an own capability');
    proxy.pause();
    legacy = await connectLegacyPeer(a, b, aId, bId);
    await eventually('the authenticated older peer advertises monitor off', async () => {
      const link = await linkView(a.c2, bId);
      return link?.state === 'up' && link.peerCapabilities?.monitor === false;
    });
    let refused = false;
    try {
      await a.c2.call('remote.attach', { machineId: bId, sessionId: echo });
    } catch (error) {
      refused = String(error).includes('capability_off');
    }
    assert(refused, 'remote.attach was not refused when monitor was disabled');
  } catch (error) {
    for (const server of [pair?.a, pair?.b]) if (server) dumpServerLog(server);
    if (proxy?.errors.length) log('proxy errors:', proxy.errors);
    throw error;
  } finally {
    legacy?.destroy();
    await proxy?.close();
    await pair?.stopAll();
  }
}
let code = 0;
try {
  await run();
  log('PASS ✓');
} catch (error) {
  code = error?.name === 'AssertionError' ? 1 : 2;
  log('FAIL ✗', error?.stack || error?.message || String(error));
}
await finishScenario(code);
