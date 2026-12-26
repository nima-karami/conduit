import { duplexPair } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { SERVER_PROTOCOL_GENERATION } from '../../../../packages/workspace/contracts/server-protocol';
import {
  failedOsOpenPicker,
  openRepoErrorOf,
  openRepoFailure,
  openRepoLost,
  startOptions,
} from './open-repo';
import { serverDownReply } from './server-calls';
import { ServerCallError, ServerClient } from './server-client';

const launchId = '00000000-0000-4000-8000-000000000001';
const start = { type: 'openRepo', path: '/repo', agentId: 'claude', requestId: 7 } as const;

it('passes on the id of the start and the space, beside everything else that was chosen', () => {
  const chosen = { launchId, space: 'space-1', roots: ['/lib'], firstMessage: '' };
  expect(startOptions({ ...start, ...chosen, projectId: 'p' })).toEqual({
    ...chosen,
    projectId: 'p',
  });
  expect(startOptions({ ...start, projectId: null })).toEqual({});
});

it.each(['session-ended', 'start-changed', 'access-ended', 'start-failed'])(
  'says %s instead of asking again',
  (reason) => {
    expect(openRepoErrorOf(new ServerCallError('refused', reason, true))).toBe(reason);
  },
);

/** An engine that says hello and then answers nothing. */
async function connected() {
  const [ours, theirs] = duplexPair();
  let asked = 0;
  theirs.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().trim().split('\n')) {
      const { id, method } = JSON.parse(line);
      asked += 1;
      if (method === 'hello')
        theirs.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, result: { serverVersion: '1.0.0', instance: 'abc', pid: 1, generation: SERVER_PROTOCOL_GENERATION } })}\n`,
        );
    }
  });
  const log = vi.fn();
  const client = new ServerClient({
    endpoint: '',
    appVersion: '1',
    connect: () => ours,
    readSecret: () => 's',
    log,
  });
  await client.open();
  const create = (timeoutMs?: number) =>
    client
      .call('sessions.create', { agentId: 'claude', home: '/repo', launchId }, { timeoutMs })
      .then(
        () => null,
        (error: unknown) => error,
      );
  return { create, drop: () => ours.destroy(), asked: () => asked };
}
const lost = { type: 'openRepo:result', requestId: 7, droppedRoots: [] };

it('may have started when the service goes away in the middle', async () => {
  const { create, drop, asked } = await connected();
  const creating = create();
  await vi.waitFor(() => expect(asked()).toBe(2));
  drop();
  const error = await creating;
  expect(openRepoLost(error)).toEqual({ checking: true });
  expect(serverDownReply(start, error)).toEqual({ ...lost, checking: true });
});

it('may have started when the answer takes too long', async () => {
  const { create } = await connected();
  expect(serverDownReply(start, await create(20))).toEqual({ ...lost, checking: true });
});

it('has not started when it was never sent', async () => {
  const { create, drop } = await connected();
  const first = create();
  drop();
  await first;
  const error = await create();
  expect(openRepoLost(error)).toEqual({ error: 'server-unavailable' });
  expect(serverDownReply(start, error)).toEqual({ ...lost, error: 'server-unavailable' });
});

it('passes on what a running service answered instead of calling it unavailable', () => {
  expect(openRepoLost(new ServerCallError('protocol', 'Engine agent starts is locked'))).toEqual({
    error: 'start-failed',
    message: 'Engine agent starts is locked',
  });
  expect(openRepoLost(new ServerCallError('server_stopping', 'Conduit is stopping'))).toEqual({
    error: 'server-unavailable',
  });
});

it('answers every start that asked, whatever the service said', () => {
  const unworded = new ServerCallError('protocol', 'Engine agent starts is locked');
  expect(openRepoFailure(unworded, true)).toEqual({
    error: 'start-failed',
    message: 'Engine agent starts is locked',
  });
  expect(openRepoFailure(new ServerCallError('refused', 'home-missing'), true)).toEqual({
    error: 'home-missing',
  });
  expect(openRepoFailure(new ServerCallError('timeout', 'late', true), true)).toEqual({
    checking: true,
  });
  // Nobody waits for a reply, so it goes to the error channel.
  expect(openRepoFailure(unworded, false)).toBeUndefined();
});

it('offers the choice again, with the reason, when an automatic open fails', () => {
  const picker = {
    id: 1,
    prefill: { home: '/w' },
    matching: [],
    other: [],
    selectedSessionId: 's',
    window: 'this' as const,
    targetPaths: ['/w'],
  };
  expect(failedOsOpenPicker(picker, new ServerCallError('refused', 'unknown-agent'))).toEqual({
    ...picker,
    selectedSessionId: null,
    startFailure: { error: 'unknown-agent' },
  });
});

it('knows every refusal of the engine, also of a space it cannot find', () => {
  expect(openRepoErrorOf(new ServerCallError('refused', 'unknown-space'))).toBe('unknown-space');
  expect(openRepoErrorOf(new ServerCallError('refused', 'home-missing'))).toBe('home-missing');
  expect(openRepoErrorOf(new Error('home-missing'))).toBeUndefined();
});
