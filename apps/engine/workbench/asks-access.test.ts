import { randomUUID } from 'node:crypto';
import type { AccessCheck } from '@conduit/protocol/network/access';
import type { AcceptedChannel, Channel } from '@conduit/protocol/network/channel';
import type { DeviceCertificate } from '@conduit/protocol/network/identity';
import { CALL_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { acceptChannel } from '../network/session/accept';

const machine = randomUUID();
const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
const phone: DeviceCertificate = {
  iss: 'https://cloud.test',
  sub: randomUUID(),
  person: randomUUID(),
  kind: 'client',
  sign: key,
  encrypt: key,
  iat: 0,
  exp: Date.now() + 86_400_000,
  serial: randomUUID(),
};

/** One message from a phone, as the relay hands it over. */
async function send(body: object, allow: boolean) {
  let deliver: Parameters<Channel['onMessage']>[0] = () => {};
  const handle = vi.fn(async () => {});
  const decide = vi.fn<AccessCheck['decide']>(() =>
    allow ? { ok: true, files: 'filtered' } : { ok: false, error: 'no_access' },
  );
  const channel: AcceptedChannel = {
    kind: 'rpc',
    name: 'workbench',
    connectionId: '',
    onMessage(listener) {
      deliver = listener;
    },
    onClose() {},
    mayStillSend() {},
    send: async () => {},
    close: vi.fn(),
  };
  acceptChannel(
    {
      machine,
      access: {
        blocked: () => null,
        reaches: () => true,
        decide,
        apply: async () => ({ ok: true, value: undefined }),
        onChanged: () => () => {},
      },
      // A start also names the space it is for, so the resolver answers for the machine there.
      resolve: ({ body }) =>
        'post' in body && z.looseObject({ type: z.string() }).parse(body.post).type === 'openRepo'
          ? [{ kind: 'machine', id: machine }]
          : [{ kind: 'session', machine, session: 's1' }],
      open: () => ({ handle, restrict() {}, dispose() {} }),
      dropped: () => {},
    },
    phone,
    channel,
  );
  await deliver(JSON.stringify(body));
  return { reached: handle.mock.calls.length > 0, asked: decide.mock.calls };
}

const requests = [
  ...Object.entries(HOST_RULES).map(([type, rule]) => ({
    name: type,
    body: { post: { type } },
    need: rule.owner === 'engine' ? rule : null,
  })),
  ...Object.entries(CALL_RULES).map(([call, rule]) => ({
    name: call,
    body: { id: randomUUID(), call, args: [] },
    need: rule,
  })),
];

it('every engine-owned message and call asks access when the caller is not local', async () => {
  for (const { name, body, need } of requests) {
    if (!need) continue;
    const refused = await send(body, false);
    expect(refused.reached, `${name} without access`).toBe(false);
    const who = { via: 'client', person: phone.person, device: phone.sub };
    const on =
      need.on === 'machine'
        ? { kind: 'machine', id: machine }
        : { kind: 'session', machine, session: 's1' };
    expect(refused.asked, name).toEqual([[who, need.action, on]]);
    expect((await send(body, true)).reached, `${name} with access`).toBe(true);
  }
});

it('no message of the app itself reaches the engine from elsewhere, whatever access says', async () => {
  const apps = requests.filter(({ need }) => !need);
  expect(apps.length).toBeGreaterThan(0);
  for (const { name, body } of apps) expect((await send(body, true)).reached, name).toBe(false);
});

/**
 * View reads and changes nothing (docs/specs/2026-12-22-network-people-and-access.md §2.1). A name added here is
 * open to everyone who may only look.
 */
const VIEW = [
  // The terminal and the window's own state.
  ...['term:start', 'term:resize', 'term:dispose', 'visible', 'window:focus', 'mcp:uiResult'],
  // Changes only what the sender's own searches cover.
  'term:cleared',
  // Messages.
  ...['mcp:thread:get', 'mcp:attachment:get', 'mcp:codexPostureQuery'],
  // Files.
  ...['requestProject', 'readDir', 'readFile', 'watchFiles', 'searchFiles', 'contentSearch'],
  ...['indexProject', 'pathExists', 'resolvePathToken', 'resolveModule', 'plan:load', 'md:image'],
  ...['html:canPreview', 'readFileChunk', 'readTree', 'previewOrigin'],
  ...['lsp:open', 'lsp:close', 'lsp:request', 'lsp:cancel', 'lsp:statusSnapshot', 'lsp:visible'],
  // Search over agents: what it may show is decided hit by hit, see find-access.test.ts.
  'find',
  // Changes.
  ...['readDiff', 'git:history', 'git:commitDiff', 'git:blame', 'git:headBlob', 'git:rangeDiff'],
  ...['git:resolveRange', 'git:refs', 'validateCommits', 'changes:subscribe', 'repo:refresh'],
  ...['repo:context', 'review:loadNotes'],
];

it('View lets through only the messages that read', () => {
  const needs = (...actions: string[]) =>
    requests.flatMap(({ name, need }) => (need && actions.includes(need.action) ? [name] : []));
  expect(needs('list', 'view', 'files.read').sort()).toEqual([...VIEW].sort());
});
