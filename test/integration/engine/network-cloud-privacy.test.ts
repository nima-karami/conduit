import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { terminalDown } from '@conduit/protocol/network/channel-messages';
import { expect, it, onTestFinished, vi } from 'vitest';
import { enrollEngine, startLiveNetworkCloud } from './live-network-cloud';
import { agentOf, connectAgent, soon, startNetworkEngine, workbench } from './network-engine';

async function filesIn(directory: string): Promise<string[]> {
  return (
    await Promise.all(
      (
        await readdir(directory, { withFileTypes: true })
      ).map(async (entry) => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? filesIn(path) : entry.isFile() ? [path] : [];
      }),
    )
  ).flat();
}

it('keeps terminal, file, mail and folder markers out of Cloud storage and logs', async () => {
  const logs = [vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write')];
  onTestFinished(() => {
    for (const stream of logs) stream.mockRestore();
  });
  const live = await startLiveNetworkCloud();
  const owner = await live.user('Alice');
  const a = await startNetworkEngine(live.origin, { listen: true });
  const b = await startNetworkEngine(live.origin, { listen: true });
  live.beforeClose(a.stop);
  live.beforeClose(b.stop);
  const home = await enrollEngine(a, live.origin, owner.api);
  const away = await enrollEngine(b, live.origin, owner.api);
  const receiver = await agentOf(a);
  const sender = await agentOf(b);
  const terminalMark = `terminal-${randomUUID()}`;
  const fileMark = `file-${randomUUID()}`;
  const mailMark = `letter-${randomUUID()}`;
  const folderMark = `folder-${randomUUID()}`;
  const file = join(a.work, 'review.txt');
  await mkdir(join(a.work, folderMark));
  await writeFile(file, fileMark);

  const peer = owner.connect();
  const editor = await workbench(peer, home);
  await editor.post({ type: 'visible', ids: [receiver.session] });
  await editor.post({ type: 'readFile', path: file });
  await vi.waitFor(() => {
    expect(editor.messages).toContainEqual(
      expect.objectContaining({
        type: 'fileContent',
        doc: expect.objectContaining({ content: fileMark }),
      }),
    );
  }, soon);
  expect(await editor.ask('folders.list', { path: a.work, hidden: false })).toMatchObject({
    value: {
      ok: true,
      value: { entries: expect.arrayContaining([expect.objectContaining({ name: folderMark })]) },
    },
  });

  a.fake.paint = Buffer.from(terminalMark);
  const term = await peer.open(home, 'terminal', receiver.session);
  const frames: string[] = [];
  term.onMessage((body) => {
    const frame = terminalDown.parse(JSON.parse(body));
    if (frame.t === 'snapshot' || frame.t === 'output') frames.push(frame.data);
  });
  await term.send(JSON.stringify({ t: 'attach', cols: 80, rows: 24 }));
  await vi.waitFor(() => expect(frames.join('')).toContain(terminalMark), soon);
  term.close();

  const markers = [terminalMark, fileMark, mailMark, folderMark];
  const needles = [...markers, ...markers.map((marker) => Buffer.from(marker).toString('base64'))];
  async function checkCloudStorage() {
    for (const path of await filesIn(live.data)) {
      const contents = await readFile(path);
      for (const marker of needles) {
        expect(path).not.toContain(marker);
        expect(contents.includes(marker), path).toBe(false);
      }
    }
  }
  const address = `${receiver.session}@${home}`;
  await vi.waitFor(
    async () =>
      expect(await sender.call('list_sessions', {})).toMatchObject({
        structuredContent: {
          sessions: expect.arrayContaining([expect.objectContaining({ address })]),
        },
      }),
    soon,
  );
  const requestId = randomUUID();
  await a.restart(async () => {
    expect(
      await sender.call('send_message', { to: [address], body: mailMark, requestId }),
    ).toMatchObject({
      structuredContent: { waiting: true },
    });
    expect(
      live.cloud.ctx.db
        .prepare('SELECT sender,recipient,state,sealed FROM mail WHERE id=?')
        .get(requestId),
    ).toMatchObject({
      sender: away,
      recipient: home,
      state: 'waiting',
      sealed: expect.any(String),
    });
    await checkCloudStorage();
  });
  const arrived = await connectAgent(a, receiver.session);
  await vi.waitFor(async () => {
    expect(await arrived.call('read_inbox', { unread_only: false })).toMatchObject({
      structuredContent: {
        messages: expect.arrayContaining([
          expect.objectContaining({ body: expect.stringContaining(mailMark) }),
        ]),
      },
    });
  }, soon);

  await live.stopCloud();
  await checkCloudStorage();
  const serverLogs = logs
    .flatMap((stream) => stream.mock.calls.map(([data]) => String(data)))
    .join('');
  for (const marker of needles) expect(serverLogs).not.toContain(marker);
}, 90_000);
