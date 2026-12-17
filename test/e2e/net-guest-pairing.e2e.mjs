import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog, phase } from './harness.mjs';
import { LinkProxy, linkView, networkState, readAudit, startServerPair } from './net-helpers.mjs';

const log = makeLog('net-guest-pairing');
const WAIT_MS = 15_000;

const fromNetwork = (server, file) =>
  JSON.parse(readFileSync(join(server.userData, 'network', file), 'utf8'));
const endpoint = (value) => {
  const [host, port] = value.split(':');
  return { host, port: Number(port) };
};

async function eventually(message, check) {
  assert(await until(check, WAIT_MS), message);
}

function writeFrame(socket, frame) {
  const body = Buffer.from(JSON.stringify(frame), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  socket.write(Buffer.concat([length, body]));
}

async function run() {
  const pair = await startServerPair({ withOwnerKey: true });
  const { a, b } = pair;
  let pairingProxy;
  let linkProxy;
  let socket;
  try {
    phase('1. Pair two independently owned guest servers across forwarded ports');
    const firstOwners = [a, b].map((side) => fromNetwork(side, 'identity.json').ownerKey);
    assert(
      firstOwners.every((owner) => owner?.privateKey),
      'both fixtures need owner keys',
    );
    assert(
      firstOwners[0].publicKey !== firstOwners[1].publicKey,
      'fixtures must have different owners',
    );
    const invite = await a.c2.call('pairing.start', { trust: 'guest' });
    const address = invite.inviteAddresses[0];
    pairingProxy = new LinkProxy(endpoint(address.pairingAddress));
    linkProxy = new LinkProxy(endpoint(address.linkAddress));
    const pairingAddress = await pairingProxy.listen();
    const linkAddress = await linkProxy.listen();
    const joined = await b.c2.call('pairing.join', {
      code: invite.code.join(' '),
      addresses: [{ pairingAddress, linkAddress }],
      expectedTrust: 'guest',
    });
    await eventually('guest pairing never offered confirmation on both sides', async () =>
      (await Promise.all([networkState(a), networkState(b)])).every(
        (s) => s.pairing?.state === 'confirm' && s.pairing?.trust === 'guest',
      ),
    );
    const [aConfirm, bConfirm] = await Promise.all([networkState(a), networkState(b)]);
    assert(bConfirm.listening.length === 0, 'joiner listened before confirmation');
    assert(
      aConfirm.pairing.fingerprintWords.length === 3 &&
        aConfirm.pairing.fingerprintWords.join(' ') === bConfirm.pairing.fingerprintWords.join(' '),
      'fingerprint words must match',
    );
    await a.c2.call('pairing.confirm', { pairingId: invite.pairingId, peerName: 'Sam' });
    await b.c2.call('pairing.confirm', { pairingId: joined.pairingId, peerName: 'Ann' });
    const { machineId: aId } = aConfirm;
    const { machineId: bId } = bConfirm;
    await eventually('guest links did not come up over the forwarded link port', async () =>
      (await Promise.all([linkView(a.c2, bId), linkView(b.c2, aId)])).every(
        (link) => link?.state === 'up',
      ),
    );
    const [aLink, bLink] = [a, b].map((side, i) => {
      const link = fromNetwork(side, 'guest-links.json').links[0];
      const owner = fromNetwork(side, 'identity.json').ownerKey;
      assert(
        link.trust === 'guest' && link.ownerTransfer === null && link.ownerKey === null,
        `${side.label} guest record`,
      );
      assert(owner.privateKey === firstOwners[i].privateKey, `${side.label} owner key changed`);
      return link;
    });
    assert(aLink.name === 'Sam' && bLink.name === 'Ann', 'guest names are local labels');
    assert(
      bLink.addresses.join(' ') === linkAddress,
      'stored endpoint must use the forwarded link port',
    );
    assert((await networkState(b)).listening.length === 0, 'joiner listened after confirmation');
    assert((await linkView(a.c2, bId)).snapshot === null, 'monitor snapshot reached a guest');

    phase('2. Authenticate as the guest and verify routed and drive requests are refused');
    const bIdentity = fromNetwork(b, 'identity.json');
    await b.stop();
    await eventually(
      'guest link did not go down',
      async () => (await linkView(a.c2, bId))?.state === 'down',
    );
    socket = connect({
      ...endpoint(linkAddress),
      servername: aId,
      ca: bLink.cert,
      cert: aLink.cert,
      key: createPrivateKey({
        key: Buffer.from(bIdentity.serverKey.privateKey, 'base64'),
        type: 'pkcs8',
        format: 'der',
      }).export({ type: 'pkcs8', format: 'pem' }),
      minVersion: 'TLSv1.3',
    });
    let error;
    let pending = Buffer.alloc(0);
    const received = [];
    socket.on('error', (err) => {
      error = err;
    });
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4) {
        const length = pending.readUInt32BE();
        if (pending.length < length + 4) break;
        received.push(JSON.parse(pending.subarray(4, length + 4).toString('utf8')));
        pending = pending.subarray(length + 4);
      }
    });
    await eventually('no hello from inviter on the authenticated guest connection', () => {
      if (error) throw error;
      return received.some((frame) => frame.t === 'hello');
    });
    const hello = received.find((frame) => frame.t === 'hello');
    assert(hello.ownerKey === null, 'guest hello contains an owner key');
    writeFrame(socket, {
      t: 'hello',
      protocol: hello.protocol,
      machineId: bId,
      serverKey: aLink.serverKey,
      ownerKey: bIdentity.ownerKey.publicKey,
      selfName: 'net-b',
      features: hello.features,
      capabilities: { messaging: true, monitor: true, drive: true },
    });
    writeFrame(socket, {
      t: 'snapshot',
      snapshot: {
        seq: 1,
        sessions: [],
        requests: [],
        youUnread: 0,
        ownerPresence: 'here',
        agents: [],
      },
    });
    writeFrame(socket, {
      t: 'call',
      id: 'guest-check',
      tool: 'list_agents',
      args: {},
      principal: { handle: 'you' },
    });
    writeFrame(socket, {
      t: 'drive.open',
      requestId: 'guest-drive',
      agentId: 'agent',
      folder: a.work,
    });
    writeFrame(socket, {
      t: 'space.sync',
      first: true,
      records: [
        {
          ids: ['guest-space'],
          name: 'Guest space',
          stamp: { n: 1, by: bId },
          deleted: false,
          fresh: true,
        },
      ],
    });
    writeFrame(socket, {
      t: 'guest.directory',
      sessions: [{ handle: 'guest-check', label: 'Barrier', tasks: false }],
    });
    await eventually('guest directory did not arrive after the rejected frames', async () => {
      if (error) throw error;
      const view = await linkView(a.c2, bId);
      return view.guestDirectory.some((row) => row.handle === 'guest-check');
    });
    assert(
      !received.some((frame) =>
        ['owner', 'snapshot', 'call.result', 'drive.result', 'space.sync'].includes(frame.t),
      ),
      'guest received a privileged frame',
    );
    await eventually('guest space sync refusal was not audited', () =>
      readAudit(a.userData).some((event) => event.kind === 'space.refused' && event.peer === bId),
    );
    const actual = await linkView(a.c2, bId);
    assert(
      actual.snapshot === null &&
        !actual.peerCapabilities.drive &&
        !actual.peerCapabilities.monitor,
      'guest acquired a privileged capability',
    );
  } finally {
    socket?.destroy();
    await Promise.all([pairingProxy?.close(), linkProxy?.close()]);
    await pair.stopAll();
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
