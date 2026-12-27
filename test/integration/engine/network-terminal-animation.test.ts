import type { IncomingMessage } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { FakeHc } from '../../../apps/engine/hc-client/testing/fake-hc';
import recording from '../../fixtures/terminal-animation/claude.json';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import { agentOf, soon, startNetworkEngine, workbench } from './network-engine';

const titleIn = (output: string) => output.split('\u001b]0;')[1]?.split('\u0007')[0];

it('sends no list and no report for what only moves on a terminal', async () => {
  const { origin, user, cloud, beforeClose } = await startLiveNetworkCloud();
  const alice = await user('Alice');
  const engine = await startNetworkEngine(origin, { listen: true });
  beforeClose(engine.stop);
  const hc: FakeHc = engine.fake;
  const machine = await enrollEngine(engine, origin, alice.api);
  const { session: agent } = await agentOf(engine);
  // A shell is named after its terminal's title, whatever runs in it.
  const { sessionId: shell } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(await engine.call('sessions.create', { agentId: 'shell:sh', home: engine.work })).result;
  await engine.call('sessions.start', { sessionId: shell });
  const peer = alice.connect();
  const editor = await workbench(peer, machine);
  await editor.post({ type: 'visible', ids: [agent, shell] });
  const watched = await Promise.all(
    [agent, shell].map(async (id) => {
      const seen: string[] = [];
      const channel = await peer.open(machine, 'terminal', id);
      channel.onMessage((body) => {
        const event = JSON.parse(body);
        if (event.t === 'output') seen.push(event.data);
      });
      await channel.send(JSON.stringify({ t: 'attach', cols: 120, rows: 40 }));
      return seen;
    }),
  );
  let reports = 0;
  cloud.app.server.on('request', (request: IncomingMessage) => {
    if (request.url === '/v2/heartbeat') reports++;
  });
  async function play() {
    let at = 0;
    for (const [time, output] of recording.events as [number, string][]) {
      await wait(time - at);
      at = time;
      for (const id of [agent, shell]) {
        hc.print(id, output);
        const title = titleIn(output);
        const terminal = hc.terminals.find((t) => t.labels['conduit.session'] === id);
        if (title && terminal) hc.emit(terminal, 'title', { title });
      }
    }
  }
  // The first time says that the agents are at work, which is news.
  await play();
  // They count as at work for 1.5 seconds after their last output, and the end of that is news too.
  await wait(700);
  const heard = editor.messages.length;
  reports = 0;
  await play();
  await wait(1000);
  expect(editor.messages.slice(heard).map(({ type }) => type)).toEqual([]);
  // It reports every 15 seconds by itself.
  expect(reports).toBeLessThanOrEqual(1);
  for (const seen of watched) expect(seen.join('')).toContain(recording.events.at(-1)?.[1]);

  await editor.post({ type: 'rename', id: agent, name: 'Renamed' });
  await vi.waitFor(() => {
    const list = editor.messages.slice(heard).findLast(({ type }) => type === 'state');
    expect(list?.sessions).toContainEqual(expect.objectContaining({ id: agent, name: 'Renamed' }));
  }, soon);
  await vi.waitFor(async () => {
    const { sessions } = unwrap(await alice.api.call('GET directory'));
    expect(sessions).toContainEqual(expect.objectContaining({ session: agent, title: 'Renamed' }));
  }, soon);
}, 60_000);
