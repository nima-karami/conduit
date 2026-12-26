import { duplexPair } from 'node:stream';
import { expect, it, vi } from 'vitest';
import {
  SERVER_EVENT_METHOD,
  SERVER_PROTOCOL_GENERATION,
} from '../../../../packages/workspace/contracts/server-protocol';
import { ServerClient } from './server-client';

/** An engine that answers, and says once that events were lost. */
async function missing(only?: 'workbench') {
  const [ours, theirs] = duplexPair();
  const asked: string[] = [];
  const write = (body: object) => theirs.write(`${JSON.stringify({ jsonrpc: '2.0', ...body })}\n`);
  const hello = {
    serverVersion: '1',
    instance: 'a',
    pid: 1,
    generation: SERVER_PROTOCOL_GENERATION,
  };
  theirs.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().trim().split('\n')) {
      const { id, method } = JSON.parse(line);
      asked.push(method);
      write({ id, result: method === 'hello' ? hello : { seq: 0 } });
    }
  });
  const client = new ServerClient({
    endpoint: '',
    appVersion: '1',
    connect: () => ours,
    readSecret: () => 's',
    log: vi.fn(),
  });
  await client.open();
  const closed = vi.fn();
  client.onClose(closed);
  await client.subscribe({ snapshot() {}, event() {} }, undefined, only);
  write({ method: SERVER_EVENT_METHOD, params: { seq: 1, type: 'missed', data: { seq: 1 } } });
  return { asked, closed, client };
}

it('ends a connection of the workbench that lost a message: no snapshot brings that one back', async () => {
  const { closed, asked } = await missing('workbench');
  await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  expect(asked).toEqual(['hello', 'events.subscribe']);
});

it('only subscribes again on any other connection', async () => {
  const { closed, asked, client } = await missing();
  await vi.waitFor(() => expect(asked).toEqual(['hello', 'events.subscribe', 'events.subscribe']));
  expect(closed).not.toHaveBeenCalled();
  client.close();
});
