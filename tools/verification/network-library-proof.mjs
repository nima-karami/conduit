import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { showDashboard } from './network-view-proof.mjs';

const note = 'Approved note for the relay test.';
const notePath = 'notes/hello.md';
const put = (path, text) => ({ kind: 'put', path, previous: null, content: { text } });
export async function proveNote({ api, page, account, shot, log }) {
  const network = account.owned[0].id;
  const call = (path, body, method) => api(`library/${network}/${path}`, body, method);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const options = await api('passkeys/options', {});
  const attestation = await page.evaluate(async (json) => {
    const credential = await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(json),
    });
    return credential.toJSON();
  }, options);
  await api('passkeys', { name: 'Proof passkey', attestation });
  async function section(name) {
    await showDashboard(page);
    await page
      .getByRole('navigation', { name: 'Dashboard' })
      .getByRole('button', { name: /^Library/ })
      .click();
    await page
      .getByRole('region', { name: 'Library', exact: true })
      .getByRole('tab', { name })
      .click();
  }
  async function approve(change) {
    assert.equal(change.state, 'pending');
    await section(/^Changes/);
    await page.locator('.lib-list').getByText(change.reason, { exact: true }).click();
    for (const file of change.files)
      await page.locator('.lib-diff').getByText(file.path, { exact: false }).first().waitFor();
    if (change.base === 0)
      await page.locator('.lib-diff').getByText(note, { exact: false }).waitFor();
    await shot(change.base === 0 ? 'review' : `agent-review-${change.base}`);
    const path = `changes/${change.id}`;
    const check = await call(`${path}/approve-options`, {});
    assert.equal(check.digest, change.digest);
    const assertion = await page.evaluate(async (json) => {
      const credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(json),
      });
      return credential.toJSON();
    }, check.options);
    const version = await call(`${path}/approve`, { assertion });
    assert.equal(version.n, change.base + 1);
    assert.deepEqual(await call('current'), version);
    await page.reload();
    return version;
  }
  const id = randomUUID();
  await call(
    `collections/${id}`,
    {
      id,
      name: 'Proof',
      paths: ['notes', 'playbooks', 'materialization.json'],
      agentRoles: ['lead', 'worker'],
      people: [],
      spaces: [],
    },
    'PUT',
  );
  const change = await call('changes', {
    id: randomUUID(),
    base: 0,
    files: [put(notePath, note)],
    reason: 'Review the new note',
  });
  assert.equal(change.author.kind, 'person');
  const version = await approve(change);
  const loaded = await call(`versions/${version.n}/file?path=${encodeURIComponent(notePath)}`);
  assert.equal(loaded.text, note);
  await section(/^History/);
  await page.locator('.lib-number').filter({ hasText: /^1$/ }).first().waitFor();
  await shot('decision');
  log('Passkey approval committed the reviewed note', { version: version.n });
  return { network, version, call, approve, section };
}
export async function proveProfiles({ first, second, page, library, log, shot, inspectProfiles }) {
  const marker = `Verified ${randomUUID()}`;
  const { call, approve, network } = library;
  const operations = [
    { kind: 'block', text: marker },
    { kind: 'key', path: ['env', 'CONDUIT_PROBE'], value: marker },
    { kind: 'registration', name: 'proof', value: { command: 'false', args: [marker] } },
    { kind: 'file', path: 'rules/network.md', source: 'playbooks/proof.md' },
  ];
  const files = [
    put('playbooks/proof.md', marker),
    put('materialization.json', JSON.stringify({ claude: operations, codex: operations })),
  ];
  async function submit(version, edits) {
    const requestId = randomUUID();
    const queued = await first.call({
      op: 'call',
      tool: 'submit_library_proposal',
      args: { version, requestId, reason: 'Profile proof', files: edits },
    });
    assert.equal(queued.changeId, requestId, queued.error?.code);
    assert.equal(queued.pending, true);
    const change = await call(`changes/${requestId}`);
    assert.equal(change.author.kind, 'agent');
    assert.equal(change.author.machine, first.machine);
    assert.deepEqual(change.files, edits);
    return change;
  }
  async function verifyProfiles(marked, generated) {
    const expected = Array.from({ length: 2 }, () => ({
      marked,
      generated,
      unrelated: 4,
    }));
    const deadline = Date.now() + 40000;
    let disks;
    do {
      disks = await inspectProfiles(marker);
      if (disks.every((disk) => disk.marked === marked && disk.generated === generated)) break;
      await delay(500);
    } while (Date.now() < deadline);
    assert.deepEqual(disks, expected);
    return disks;
  }

  const requestId = randomUUID();
  const what = 'Profile proof incident';
  const friction = await second.call({
    op: 'call',
    tool: 'record_friction',
    args: { requestId, what },
  });
  assert(
    !friction.rpcError && !friction.error,
    'record_friction refused by the signed-in MCP host',
  );
  assert.equal(friction.entryId, requestId);
  assert(
    (await call('friction')).entries.some(
      (entry) =>
        entry.id === requestId && entry.what === what && entry.by.machine === second.machine,
    ),
  );
  await library.section(/^Friction/);
  await page.locator('.lib').getByText(what, { exact: false }).first().waitFor();
  await shot('friction');
  await waitForNote(first, library.version);
  const pending = await submit(library.version.n, files);
  await verifyProfiles(0, 0);
  const revision = await approve(pending);
  async function waitForNote(engine, version) {
    const deadline = Date.now() + 40000;
    for (;;) {
      const result = await engine.call({
        op: 'call',
        tool: 'read_library',
        args: { path: notePath },
      });
      if (result.version === version.n && result.text === note) break;
      assert(Date.now() < deadline, 'Approved note did not reach the agent');
      await delay(500);
    }
  }
  async function applied(version, expected) {
    for (const engine of [first, second]) {
      await waitForNote(engine, version);
      await engine.call({ op: 'apply', network, expected });
    }
  }
  await applied(revision, marker);
  await verifyProfiles(7, 2);
  log('Agent proposal applied on both engines', { version: revision.n });
  async function remove() {
    const tree = await call(`versions/${revision.n}/tree`);
    const edits = files.map(({ path }) => ({
      kind: 'delete',
      path,
      previous: tree.find((entry) => entry.path === path).oid,
    }));
    const change = await submit(revision.n, edits);
    await verifyProfiles(7, 2);
    const removed = await approve(change);
    await applied(removed, null);
    await verifyProfiles(0, 0);
    await shot('agent-removal-approved');
    log('Removal retained personal settings', { version: removed.n });
    return removed;
  }
  return { revision, remove };
}
