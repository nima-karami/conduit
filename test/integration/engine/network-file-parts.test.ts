import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FileContentDTO, HostToWebview } from '@conduit/workspace/protocol';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createRemoteSession } from '../../../packages/client/host/remote-session';
import { soon, startEngine } from './network-engine';

async function openedThere() {
  const host = await startEngine();
  const { client, machine } = await host.join();
  await host.call('sessions.create', { agentId: 'shell:sh', home: host.work });
  const peer = host.cloud.connect(client);
  onTestFinished(() => peer.close());
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const heard: HostToWebview[] = [];
  const session = createRemoteSession(machine, peer, {
    emit: (message) => heard.push(message),
    owner: () => true,
    workbench() {},
    end() {},
    terminal() {},
    typing() {},
  });
  onTestFinished(() => session.close('session_ended'));
  session.post({ type: 'visible', ids: [] });
  await vi.waitFor(() => expect(heard.map(({ type }) => type)).toContain('state'), soon);
  const docs = (): FileContentDTO[] =>
    heard.flatMap((message) => (message.type === 'fileContent' ? [message.doc] : []));
  return { host, session, docs };
}

it('opens a small file while a large image is still coming, and then the same image', async () => {
  const { host, session, docs } = await openedThere();
  const image = join(host.work, 'large.png');
  const bytes = randomBytes(12 * 1024 * 1024 + 1);
  writeFileSync(image, bytes);
  const note = join(host.work, 'note.md');
  writeFileSync(note, '# Note\n');
  host.cloud.delayRelay(20);
  session.post({ type: 'readFile', path: image });
  await new Promise((resolve) => setTimeout(resolve, 200));
  session.post({ type: 'readFile', path: note });
  await vi.waitFor(() => expect(docs()).toHaveLength(2), soon);
  expect(docs().map(({ path }) => path)).toEqual([note, image]);
  expect(docs()[1].image?.bytes).toBe(bytes.length);
  // Not toBe: a failure would print the image.
  const same = docs()[1].image?.dataUrl === `data:image/png;base64,${bytes.toString('base64')}`;
  expect(same).toBe(true);
});
