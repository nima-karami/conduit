import { type Channel, createChannels } from '@conduit/protocol/network/channel';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { parseLspMessage } from '@conduit/workspace/lsp-protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fileArguments, gitArguments } from '../../../apps/engine/workbench/files/file-arguments';
import { createTransport } from './transport';

const machine = crypto.randomUUID();
const at = (path: string) => qualify(machine, path);
const heard = vi.fn<(call: string, args: unknown[]) => void>();
let bridge: typeof import('../bridge');
let stop = () => {};

beforeEach(async () => {
  vi.resetModules();
  bridge = await import('../bridge');
  const engine = createChannels({
    first: false,
    post: (frame) => client.receive(frame),
    accept: (ch: Channel) =>
      ch.onMessage(async (body) => {
        const { id, call, args } = JSON.parse(body);
        heard(call, args);
        await ch.send(JSON.stringify({ id, ok: true, value: { ok: true } }));
      }),
  });
  const client = createChannels({
    first: true,
    post: (frame) => engine.receive(frame),
    accept: () => {
      throw Error('The engine opens nothing here');
    },
  });
  const transport = createTransport({
    peer: {
      open: async (_to, kind, name) => client.open(kind, name),
      state: () => 'online',
      onState: () => () => {},
      onEvent: () => () => {},
    },
    online: () => true,
    owner: () => true,
    terminal: vi.fn(),
    closeSession: vi.fn(),
    closeViews: vi.fn(),
  });
  stop = bridge.installTransport(transport);
});
afterEach(() => {
  stop();
  heard.mockReset();
});

const readers: Record<string, (args: unknown[]) => unknown> = {
  writeFile: (args) => fileArguments.writeFile.parse(args),
  fsMutate: (args) => fileArguments.fsMutate.parse(args),
  fsMove: (args) => fileArguments.fsMove.parse(args),
  fsCopy: (args) => fileArguments.fsCopy.parse(args),
  gitAction: (args) => gitArguments.parse(args),
  'lsp:request': (args) => args.length === 1 && parseLspMessage(args[0]),
};
const lines: [number, number] = [1, 2];
const range = { new: lines, old: lines };
const expected = { head: 'a', work: 'b' };

it.each<[string, string, () => Promise<unknown>]>([
  ['a save by hand', 'writeFile', () => bridge.writeFile(at('/f'), 'text')],
  ['a save by hand, said so', 'writeFile', () => bridge.writeFile(at('/f'), 'text', undefined)],
  ['auto save', 'writeFile', () => bridge.writeFile(at('/f'), 'text', { expected: 'old' })],
  [
    'a save of anything',
    'writeFile',
    () => bridge.writeFile(at('/f'), '', { expected: undefined }),
  ],
  ['a move', 'fsMove', () => bridge.fsDndMove(at('/f'), at('/g'))],
  ['a move over', 'fsMove', () => bridge.fsDndMove(at('/f'), at('/g'), { onConflict: 'replace' })],
  [
    'a move, undecided',
    'fsMove',
    () => bridge.fsDndMove(at('/f'), at('/g'), { onConflict: undefined }),
  ],
  ['a copy', 'fsCopy', () => bridge.fsDndCopy(at('/f'), at('/g'))],
  ['a copy over', 'fsCopy', () => bridge.fsDndCopy(at('/f'), at('/g'), { onConflict: 'rename' })],
  ['a rename', 'fsMutate', () => bridge.fsMutate({ op: 'rename', from: at('/f'), to: at('/g') })],
  [
    'stage a file',
    'gitAction',
    () => bridge.gitAction({ root: at('/r'), op: 'stageFile', path: 'f', paths: undefined }),
  ],
  [
    'stage all',
    'gitAction',
    () => bridge.gitAction({ root: at('/r'), op: 'stageAll', path: undefined }),
  ],
  [
    'stage these',
    'gitAction',
    () => bridge.gitAction({ root: at('/r'), op: 'stageAll', paths: ['f'] }),
  ],
  [
    'stash',
    'gitAction',
    () => bridge.gitAction({ root: at('/r'), op: 'stashPush', path: undefined }),
  ],
  [
    'stage a hunk',
    'gitAction',
    () => bridge.gitAction({ root: at('/r'), op: 'stageHunk', path: 'f', range }),
  ],
  [
    'discard a hunk',
    'gitAction',
    () =>
      bridge.gitAction({ root: at('/r'), op: 'discardHunk', path: 'f', range, expect: expected }),
  ],
  [
    'a language question',
    'lsp:request',
    () =>
      bridge.lspInvoke({
        type: 'lsp:request',
        requestId: 'r',
        path: at('/f.ts'),
        version: 1,
        op: 'hover',
        line: 1,
        character: 1,
      }),
  ],
])('the other machine can read %s', async (_what, name, ask) => {
  await ask();
  expect(heard).toHaveBeenCalledOnce();
  const [call, args] = heard.mock.calls[0];
  expect(call).toBe(name);
  expect(args.filter((arg) => arg === null)).toEqual([]);
  expect(readers[name](args)).toBeTruthy();
});
