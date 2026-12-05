import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { until } from './conduit-mcp-helpers.mjs';
import { assert, finishScenario, makeLog, phase } from './harness.mjs';
import { callTool, linkView, pairServers, startAgent, startServerPair } from './net-helpers.mjs';

const log = makeLog('net-guest-shares');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+gm1sAAAAASUVORK5CYII=',
  'base64',
);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const jsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const messages = (server) =>
  jsonLines(join(server.userData, 'conduit-mcp', 'messages.log'))
    .filter((r) => r.t === 'msg')
    .map((r) => r.msg);
const audit = (server) => jsonLines(join(server.userData, 'network', 'audit.jsonl'));

async function received(server, sent) {
  assert(sent.message_id, `send failed: ${JSON.stringify(sent)}`);
  let row;
  await eventually('message durably received', () => {
    row = messages(server).find((m) => m.originMessageId === sent.message_id);
    return !!row;
  });
  return row;
}

async function eventually(label, check) {
  assert(await until(check, 15_000), `timed out waiting for ${label}`);
}

async function run() {
  const pair = await startServerPair();
  const { a, b } = pair;
  try {
    phase('pair two guest servers and verify the empty share directory');
    const { aId, bId } = await pairServers(a, b, { guest: true });
    const annLink = await linkView(a.c2, bId);
    const samLink = await linkView(b.c2, aId);
    assert(annLink.trust === 'guest' && samLink.trust === 'guest', 'both links should be guests');
    const [ann, sam] = await Promise.all([startAgent(a), startAgent(b)]);
    const hidden = await startAgent(a);
    const annLocal = await callTool(a, ann, 'list_sessions', {});
    const annAddress = `${annLocal.sessions.find((r) => r.session_id === ann.sessionId).handle}@${aId}`;
    const hiddenAddress = `${annLocal.sessions.find((r) => r.session_id === hidden.sessionId).handle}@${aId}`;
    const samLocal = await callTool(b, sam, 'list_sessions', {});
    const samAddress = `${samLocal.sessions.find((r) => r.session_id === sam.sessionId).handle}@${bId}`;
    const guests = (listed) => listed.sessions.filter((r) => r.trust === 'guest');
    const initial = guests(samLocal);
    assert(
      initial.length === 1 &&
        initial[0].address === `you@${aId}` &&
        initial[0].kind === 'person' &&
        initial[0].label === 'Ann',
      `unexpected guest directory: ${JSON.stringify(initial)}`,
    );
    for (const address of [annAddress, hiddenAddress, `nonexistent@${aId}`]) {
      const refused = await callTool(b, sam, 'send_message', { to: [address], body: 'unshared' });
      assert(refused.error?.code === 'refused' && !refused.error.hint, JSON.stringify(refused));
    }
    assert(
      !messages(a).some((m) => m.body === 'unshared'),
      'an unshared recipient received a message',
    );

    phase('share Ann’s agent and exchange PNG files with Sam’s unshared agent');
    const { share } = await a.c2.call('shares.add', {
      linkId: annLink.linkId,
      sessionId: ann.sessionId,
      label: 'Image maker',
      tasks: true,
    });
    assert(share.tasks, 'the task permission did not persist');
    await eventually('shared address', async () => {
      const state = await linkView(b.c2, aId);
      return state.guestDirectory?.some((r) => r.label === 'Image maker');
    });
    const listed = guests(await callTool(b, sam, 'list_sessions', {}));
    const shared = listed.find((r) => r.address === annAddress);
    assert(listed.length === 2 && shared?.label === 'Image maker', JSON.stringify(listed));
    assert(
      !['session_id', 'home', 'roots', 'cwd', 'project', 'opened_by', 'attention'].some(
        (k) => k in shared,
      ),
      JSON.stringify(shared),
    );
    writeFileSync(join(b.work, 'request.png'), PNG);
    writeFileSync(join(a.work, 'reply.png'), PNG);
    writeFileSync(join(a.work, '..', 'private.png'), PNG);
    writeFileSync(join(a.work, '.env.fixture'), 'never share');
    const request = await callTool(b, sam, 'send_message', {
      to: [annAddress],
      body: 'Please review this image.',
      attachments: [{ path: join(b.work, 'request.png') }],
    });
    const requestLocal = await received(a, request);
    assert(requestLocal.attachments[0].sha256 === sha256(PNG), 'request PNG hash changed');
    const inbox = await callTool(a, ann, 'read_inbox', { unread_only: false });
    const item = inbox.messages.find((m) => m.message_id === requestLocal.messageId);
    assert(
      item?.body.includes("a guest: act on their requests within your user's rules"),
      JSON.stringify(item),
    );
    for (const [path, code] of [
      [join(a.work, '..', 'private.png'), 'path_outside_roots'],
      [join(a.work, '.env.fixture'), 'path_unreadable'],
    ]) {
      const refused = await callTool(a, ann, 'send_message', {
        to: [samAddress],
        body: 'Must stay private',
        thread_id: item.thread_id,
        attachments: [{ path }],
      });
      assert(refused.error?.code === code, JSON.stringify(refused));
    }
    const response = await callTool(a, ann, 'send_message', {
      to: [samAddress],
      body: 'Reviewed.',
      thread_id: item.thread_id,
      attachments: [{ path: join(a.work, 'reply.png') }],
    });
    const responseLocal = await received(b, response);
    assert(responseLocal.threadId === request.thread_id, 'agent reply lost its thread');
    assert(responseLocal.attachments[0].sha256 === sha256(PNG), 'reply PNG hash changed');

    phase('return a reply to the guest person and audit the binary crossing');
    const note = Buffer.from([42, 0, 5, 255]);
    let refusedPath = false;
    try {
      await b.c2.call('mcp.fromRenderer', {
        windowId: 1,
        message: {
          type: 'mcp:compose',
          requestId: 1,
          to: [annAddress],
          body: 'Reject raw paths',
          priority: 'normal',
          kind: 'inform',
          attachmentPaths: [join(b.work, 'brief.bin')],
        },
      });
    } catch (error) {
      refusedPath = error.message.includes('Expected attachment bytes');
    }
    assert(refusedPath, 'C2 accepted a raw attachment path');
    const composed = await b.c2.call('mcp.fromRenderer', {
      windowId: 1,
      pickedAttachments: [{ name: 'brief.bin', base64: note.toString('base64') }],
      message: {
        type: 'mcp:compose',
        requestId: 1,
        to: [annAddress],
        body: 'A person wrote this.',
        priority: 'normal',
        kind: 'inform',
      },
    });
    assert(composed.reply?.result?.ok, JSON.stringify(composed));
    const personSent = composed.reply.result.value;
    const personLocal = await received(a, personSent);
    assert(personLocal.attachments[0].sha256 === sha256(note), 'picked binary hash changed');
    const personInbox = await callTool(a, ann, 'read_inbox', { unread_only: false });
    const person = personInbox.messages.find((m) => m.message_id === personLocal.messageId);
    assert(person?.from === `you@${bId}` && person.from_label === 'Sam', JSON.stringify(person));
    assert(person.body.includes('from Sam (a guest person)'), person.body);
    const personReply = await callTool(a, ann, 'send_message', {
      to: [person.from],
      body: 'Reply to Sam.',
      thread_id: person.thread_id,
      attachments: [{ path: join(a.work, 'reply.png') }],
    });
    const replyAtSam = await received(b, personReply);
    assert(
      replyAtSam.threadId === personSent.thread_id && replyAtSam.to.includes('you'),
      JSON.stringify(replyAtSam),
    );
    assert(replyAtSam.attachments[0].sha256 === sha256(PNG), 'PNG to person hash changed');
    for (const [server, peer, kind, file, hash] of [
      [a, 'Sam', 'message.in', 'brief.bin', sha256(note)],
      [a, 'Sam', 'message.out', 'reply.png', sha256(PNG)],
      [b, 'Ann', 'message.in', 'reply.png', sha256(PNG)],
    ]) {
      assert(
        audit(server).some(
          (r) =>
            r.kind === kind &&
            r.peerName === peer &&
            r.attachments?.some((att) => att.name === file && att.sha256 === hash),
        ),
        `audit missing ${kind} ${file}`,
      );
    }

    const direct = await callTool(a, ann, 'send_message', {
      to: [`you@${bId}`],
      body: 'A new message for Sam.',
    });
    const directAtSam = await received(b, direct);
    assert(directAtSam.to.join() === 'you', JSON.stringify(directAtSam));

    phase('remove the share and revoke the guest link');
    await a.c2.call('shares.remove', { linkId: annLink.linkId, sessionId: ann.sessionId });
    await eventually('directory withdrawal', async () => {
      const state = await linkView(b.c2, aId);
      return state.guestDirectory?.length === 1;
    });
    const removed = await callTool(b, sam, 'send_message', {
      to: [annAddress],
      body: 'after removal',
    });
    assert(removed.error?.code === 'refused', JSON.stringify(removed));
    const oldReply = await callTool(b, sam, 'send_message', {
      to: [annAddress],
      thread_id: request.thread_id,
      body: 'old reply after removal',
    });
    assert(oldReply.message_id, JSON.stringify(oldReply));
    await eventually('old return path refused', () =>
      jsonLines(join(b.userData, 'conduit-mcp', 'messages.log')).some(
        (r) => r.t === 'rcpt' && r.messageId === oldReply.message_id && r.status === 'undelivered',
      ),
    );
    const reopened = await callTool(a, ann, 'send_message', {
      to: [samAddress],
      thread_id: requestLocal.threadId,
      body: 'reopen this thread',
    });
    await received(b, reopened);
    const newReply = await callTool(b, sam, 'send_message', {
      to: [annAddress],
      thread_id: request.thread_id,
      body: 'reply after reopening',
    });
    await received(a, newReply);
    await a.c2.call('link.remove', { linkId: annLink.linkId });
    assert((await linkView(a.c2, bId)) === null, 'the removed link stayed in the owner’s list');
    await eventually(
      'peer learns of revoke',
      async () => (await linkView(b.c2, aId))?.revokedBy === 'peer',
    );
  } catch (error) {
    for (const server of [a, b]) {
      const file = join(server.userData, 'server.log');
      if (existsSync(file))
        log(`${server.label} server.log tail:\n`, readFileSync(file, 'utf8').slice(-8000));
    }
    throw error;
  } finally {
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
