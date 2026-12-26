import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function observe(read, label, timeout = 45000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = await read();
    if (found) return found;
    assert(Date.now() < deadline, `Timed out waiting for ${label}`);
    await delay(500);
  }
}
export async function tool(engine, name, args = {}, sessionId) {
  const value = await engine.call({ op: 'call', tool: name, args, sessionId });
  assert(
    value && !value.rpcError && !value.error,
    `${name} failed (${value?.error?.code ?? 'unexpected response'})`,
  );
  return value;
}
async function inbox(engine, text, sessionId) {
  const result = await tool(engine, 'read_inbox', { unread_only: false }, sessionId);
  return result.messages.filter((m) => m.body.includes(text));
}
export async function proveMessaging(first, second, log) {
  for (const [sender, receiver] of [
    [first, second],
    [second, first],
  ]) {
    const address = await observe(async () => {
      const listed = await tool(sender, 'list_sessions');
      return listed.sessions.find(
        (s) =>
          s.session_id === receiver.ready.agentSessionId &&
          s.address?.endsWith(`@${receiver.machine}`),
      )?.address;
    }, 'remote lead address');
    const body = `Message ${randomUUID()}`;
    const sent = await tool(sender, 'send_message', { to: [address], body });
    assert.equal(sent.recipients.length, 1);
    await observe(async () => {
      const messages = await inbox(receiver, body);
      assert(messages.length <= 1, 'Duplicate remote message');
      if (messages.length)
        assert.equal(messages[0].from, `${sender.ready.agentSessionId}@${sender.machine}`);
      return messages.length === 1;
    }, 'remote message');
  }
  log('Both agents received one remote message');
}
export async function checkWorker(second, worker, parent, message) {
  await observe(
    () => second.call({ op: 'worker-ready', sessionId: worker.session }),
    'worker MCP host',
  );
  const brief = await inbox(second, message, worker.session);
  assert.equal(brief.length, 1);
  assert.equal(brief[0].from, `${parent.session}@${parent.machine}`);
}
export async function proveOrchestration({
  first,
  second,
  directory,
  revision,
  log,
  disconnectLead,
  checkStep,
}) {
  const parent = { machine: first.machine, session: first.ready.agentSessionId };
  const children = async () =>
    (await directory()).sessions.filter(
      (s) =>
        s.machine === second.machine &&
        s.openedBy?.machine === parent.machine &&
        s.openedBy.session === parent.session,
    );
  const launch = {
    machine: second.machine,
    path: second.ready.work,
    agent: 'network-fixture-claude',
    message: `Check Library version ${revision.n}. ${randomUUID()}`,
    requestId: randomUUID(),
    label: 'Worker on Second machine',
    parentTask: 'none',
  };
  const refused = await first.call({
    op: 'call',
    tool: 'open_session',
    args: { ...launch, path: join(launch.path, randomUUID()), requestId: randomUUID() },
  });
  assert.equal(refused.error?.code, 'not_found');
  assert.deepEqual(await children(), []);
  const lost = await first.call({
    op: 'launch-without-result',
    tool: 'open_session',
    args: launch,
  });
  assert.equal(lost.outcome, 'unobserved');
  const child = await observe(async () => {
    const matches = await children();
    assert(matches.length <= 1, 'Duplicate launch');
    return matches[0];
  }, 'worker in the directory');
  assert.deepEqual(child.openedBy, parent);
  const again = await tool(first, 'open_session', launch);
  assert.equal(again.session_id, child.session);
  const conflict = await first.call({
    op: 'call',
    tool: 'open_session',
    args: { ...launch, message: 'A different brief' },
  });
  assert.equal(conflict.error?.code, 'invalid_args');
  assert.equal(conflict.error?.reason, 'conflict');
  assert.equal((await children()).length, 1);
  const worker = { machine: second.machine, session: child.session };
  await checkWorker(second, worker, parent, launch.message);
  const playbook = await tool(
    second,
    'read_library',
    { path: 'playbooks/proof.md' },
    worker.session,
  );
  assert.equal(playbook.version, revision.n);
  assert.match(playbook.text, /^Verified /);
  const assignments = async () =>
    (await directory()).connections.filter(
      (c) =>
        c.kind === 'leads' &&
        c.from.machine === parent.machine &&
        c.from.session === parent.session &&
        c.to.machine === worker.machine &&
        c.to.session === worker.session,
    );
  const task = await observe(
    async () => (await assignments()).find((c) => c.state === 'active')?.task,
    'active task',
  );
  assert.equal(task, again.task);
  log('Launch recovered once with the expected parent, brief and task');
  await checkStep('report-failure', async () => {
    const args = { task, text: `Report ${randomUUID()}`, requestId: randomUUID() };
    const restore = await disconnectLead(args.text);
    try {
      await tool(second, 'submit_worker_report', args, worker.session);
      await restore.waitForSealed();
    } finally {
      restore.resume();
    }
    const restoredAt = Date.now();
    // The reconnect delay alone may reach 60 seconds before the next handshake.
    await observe(
      async () => (await directory()).machines.some((m) => m.id === first.machine && m.online),
      'lead back online',
      90000,
    );
    log('Lead reconnected after sealed delivery was queued', {
      elapsedMs: Date.now() - restoredAt,
    });
    await observe(async () => (await inbox(first, args.text)).length === 1, 'parent report');
    await observe(
      async () => (await assignments()).some((c) => c.task === task && c.state === 'done'),
      'completed task',
    );
    await tool(second, 'submit_worker_report', args, worker.session);
    const reports = await inbox(first, args.text);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].from, `${worker.session}@${worker.machine}`);
    assert.equal((await inbox(second, args.text, worker.session)).length, 0);
    assert.equal((await inbox(second, args.text)).length, 0);
    log('The sealed report reached only its parent and completed the task');
  });
  return { worker, task, parent, launch };
}
