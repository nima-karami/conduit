import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { MAX_DOCUMENT_BYTES } from '@conduit/node-support/workbench/conduit-fs';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { describe, expect, it, vi } from 'vitest';
import { silentPipe, withoutWaiting } from '../../../../test/helpers/silent-pipe';
import { testTempDir } from '../../../../test/helpers/temp-roots';
import { createDocuments } from './window-documents';

/** Holds a plan back between its reading and its answer. */
let held: { read: Promise<void>; reading(): void } | undefined;
let plansRead = 0;
vi.mock('@conduit/node-support/workbench/conduit-fs', async (original) => {
  const real = await original<typeof import('@conduit/node-support/workbench/conduit-fs')>();
  return {
    ...real,
    async readPlan(...asked: Parameters<typeof real.readPlan>) {
      const plan = await real.readPlan(...asked);
      plansRead++;
      held?.reading();
      await held?.read;
      return plan;
    },
  };
});

function setup() {
  const root = testTempDir('docs-'),
    outside = testTempDir('other-');
  const messages: HostToWebview[] = [];
  const docs = createDocuments();
  const client = docs.open({
    who: { via: 'client', person: 'reader', device: 'other' },
    roots: () => [root],
    allow: () => true,
    emit: (m) => messages.push(m),
  });
  return { root, outside, client, messages, docs };
}

it('uses a shared .conduit directory for the machine owner while keeping guests confined', async () => {
  const { root, outside, client, messages, docs } = setup();
  const localMessages: HostToWebview[] = [];
  const local = docs.open({
    who: 'local',
    roots: () => [root],
    allow: () => true,
    emit: (m) => localMessages.push(m),
  });
  try {
    symlinkSync(outside, join(root, '.conduit'), 'junction');
    mkdirSync(join(outside, 'plans'));
    writeFileSync(join(outside, 'plans', 'p.md'), '# Shared plan');
    await local.post({ type: 'plan:load', root, slug: 'p' });
    await local.post({
      type: 'plan:write',
      root,
      slug: 'q',
      base: null,
      markdown: '# Shared write',
    });
    expect(localMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'plan:doc', markdown: '# Shared plan' }),
      ]),
    );
    expect(readFileSync(join(outside, 'plans', 'q.md'), 'utf8')).toBe('# Shared write');
    await client.post({ type: 'plan:load', root, slug: 'p' });
    expect(messages).toEqual([]);
  } finally {
    docs.close();
  }
});
it('refuses writes to a folder or a real path outside the session', async () => {
  const { root, outside, client, docs } = setup();
  const write = { type: 'plan:write', slug: 'p', base: null, markdown: 'not allowed' };
  try {
    await client.post({ ...write, root: outside });
    expect(existsSync(join(outside, '.conduit'))).toBe(false);
    mkdirSync(join(root, '.conduit'), { recursive: true });
    symlinkSync(outside, join(root, '.conduit', 'plans'), 'junction');
    await client.post({ ...write, root });
    expect(existsSync(join(outside, 'p.md'))).toBe(false);
  } finally {
    docs.close();
  }
});

it('sends the refusal for a stale plan save only to the window that made it', async () => {
  const { root, client, docs, messages } = setup();
  const heard: HostToWebview[] = [];
  const other = docs.open({
    who: 'local',
    roots: () => [root],
    allow: () => true,
    emit: (message) => heard.push(message),
  });
  try {
    const write = { type: 'plan:write', root, slug: 'plan', base: null, markdown: 'Original' };
    await client.post(write);
    await other.post({ type: 'plan:load', root, slug: 'plan' });
    await client.post({ ...write, markdown: 'Stale edit' });
    const refusal = expect.objectContaining({
      type: 'plan:doc',
      markdown: 'Original',
      writeRefused: true,
    });
    expect(messages).toContainEqual(refusal);
    expect(heard).not.toContainEqual(refusal);
  } finally {
    docs.close();
  }
});
it('serializes competing saves, replies with the current plan, and stops pushes on disconnect', async () => {
  const { root, client, messages, docs } = setup();
  const other: HostToWebview[] = [];
  const peer = docs.open({
    who: { via: 'client', person: 'reader', device: 'other' },
    roots: () => [root],
    allow: () => true,
    emit: (m) => other.push(m),
  });
  const request = { type: 'plan:write', root, slug: 'plan', base: null, markdown: 'one' };
  try {
    await Promise.all([client.post(request), peer.post({ ...request, markdown: 'two' })]);
    const file = join(root, '.conduit', 'plans', 'plan.md');
    expect(readFileSync(file, 'utf8')).toBe('one');
    expect(messages).toContainEqual(
      expect.objectContaining({ type: 'plan:doc', origin: 'write-ack', markdown: 'one' }),
    );
    expect(other).toContainEqual(
      expect.objectContaining({ type: 'plan:doc', origin: 'external', markdown: 'one' }),
    );
    peer.close();
    const count = other.length;
    await client.post({ type: 'plan:load', root, slug: 'plan' });
    expect(messages.slice(-2).map((m) => m.type)).toEqual(['plan:doc', 'plan:comments']);
    expect(other).toHaveLength(count);
  } finally {
    docs.close();
  }
});
it('refuses every document write without files.write and never publishes another window’s data', async () => {
  const { root, outside, client, docs } = setup();
  const seen: HostToWebview[] = [];
  const allow = vi.fn((action: string) => action === 'files.read');
  const viewer = docs.open({
    who: { via: 'client', person: 'reader', device: 'other' },
    roots: () => [root],
    allow,
    emit: (m) => seen.push(m),
  });
  const hidden = docs.open({
    who: { via: 'client', person: 'reader', device: 'other' },
    roots: () => [outside],
    allow: () => true,
    emit: (m) => seen.push(m),
  });
  try {
    for (const message of [
      { type: 'plan:setComments', root, slug: 'plan', patch: { type: 'delete', id: 'before' } },
      { type: 'plan:write', root, slug: 'plan', base: null, markdown: 'bad' },
    ]) {
      allow.mockClear();
      expect(await viewer.post(message)).toBeUndefined();
      expect(allow.mock.calls.some(([action]) => action === 'files.write')).toBe(true);
    }
    expect(seen.map((m) => m.type)).toEqual(['plan:error', 'plan:error']);
    expect(seen.at(-1)).toMatchObject({ op: 'write', message: 'Could not access the plan.' });
    expect(existsSync(join(root, '.conduit', 'plans', 'plan.md'))).toBe(false);
    viewer.close();
    seen.length = 0;
    await client.post({ type: 'plan:write', root, slug: 'p', base: null, markdown: 'private' });
    expect(seen.filter((m) => m.type !== 'plan:doc')).toEqual([]);
    expect(await hidden.post({ type: 'persistDocs', docs: [] })).toBeNull();
  } finally {
    docs.close();
  }
});

it('reads an external plan change', async () => {
  const { root, client, messages, docs } = setup();
  try {
    await client.post({ type: 'plan:write', root, slug: 'intro', base: null, markdown: 'old' });
    writeFileSync(join(root, '.conduit', 'plans', 'intro.md'), 'external');
    await vi.waitFor(
      () =>
        expect(messages).toContainEqual(
          expect.objectContaining({ type: 'plan:doc', markdown: 'external', origin: 'external' }),
        ),
      { timeout: 6000 },
    );
  } finally {
    docs.close();
  }
}, 8000);

it('checks a queued save again after the sender disconnects', async () => {
  const { root, client, docs } = setup();
  try {
    const request = { type: 'plan:write', root, slug: 'example', base: null, markdown: 'first' };
    const one = client.post(request);
    const two = client.post({ ...request, base: 'first', markdown: 'later' });
    client.close();
    await Promise.all([one, two]);
    expect(readFileSync(join(root, '.conduit', 'plans', 'example.md'), 'utf8')).toBe('first');
  } finally {
    docs.close();
  }
});
it('returns a short failure to a remote caller without the local path', async () => {
  const { root, client, messages, docs } = setup();
  try {
    writeFileSync(join(root, '.conduit'), 'file');
    await client.post({ type: 'plan:write', root, slug: 'p', base: null, markdown: 'body' });
    expect(messages.at(-1)).toMatchObject({
      type: 'plan:error',
      message: 'Could not access the plan.',
    });
    expect(JSON.stringify(messages.at(-1))).not.toContain('ENOTDIR');
  } finally {
    docs.close();
  }
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps comments that are there and can’t be read',
  async () => {
    const { root, client, messages, docs } = setup();
    const kept = JSON.stringify({ version: 1, comments: [] });
    const file = join(root, '.conduit', 'plans', 'p.comments.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, kept);
    chmodSync(file, 0o200);
    try {
      const patch = { type: 'delete', id: 'none' };
      await client.post({ type: 'plan:load', root, slug: 'p' });
      await client.post({ type: 'plan:setComments', root, slug: 'p', patch });
      expect(messages.map((m) => m.type)).toEqual(['plan:error', 'plan:error']);
      chmodSync(file, 0o600);
      expect(readFileSync(file, 'utf8')).toBe(kept);
    } finally {
      docs.close();
    }
  },
);

const patch = { type: 'delete', id: 'none' };
describe.each(['{"version":1,"comments":[{"id":"old","text":"Ol', '{"version":2,"comments":[]}'])(
  'plans/p.comments.json holding %s',
  (content) => {
    it.each(['local', 'guest'])('is named to the %s, and no save replaces it', async (who) => {
      const { root, docs } = setup();
      const file = join(root, '.conduit', 'plans', 'p.comments.json');
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, content);
      const said: HostToWebview[] = [];
      const client = docs.open({
        who: who === 'local' ? 'local' : { via: 'client', person: 'reader', device: 'other' },
        roots: () => [root],
        allow: () => true,
        emit: (m) => said.push(m),
      });
      const problem = expect.objectContaining({
        type: 'plan:error',
        message: expect.stringContaining('p.comments.json'),
      });
      try {
        await client.post({ type: 'plan:load', root, slug: 'p' });
        expect(said).toContainEqual(problem);
        said.length = 0;
        await client.post({ type: 'plan:setComments', root, slug: 'p', patch });
        expect(said).toContainEqual(problem);
        expect(JSON.stringify(said)).not.toContain('Ol');
        expect(readFileSync(file, 'utf8')).toBe(content);
      } finally {
        docs.close();
      }
    });
  },
);

it.skipIf(process.platform === 'win32').each(['plans/p.md', 'plans/p.comments.json'])(
  'never waits for a pipe in place of %s',
  async (name) => {
    const { root, messages, docs } = setup();
    try {
      mkdirSync(join(root, '.conduit', 'plans'), { recursive: true });
      silentPipe(join(root, '.conduit', name));
      await withoutWaiting(async () => {
        const client = docs.open({
          who: 'local',
          roots: () => [root],
          allow: () => true,
          emit: (m) => messages.push(m),
        });
        await client.post({ type: 'plan:load', root, slug: 'p' });
        await client.post({ type: 'plan:setComments', root, slug: 'p', patch });
      });
      const refused = messages.filter((m) => m.type === 'plan:error');
      expect(refused.length).toBeGreaterThan(0);
      const told = name === 'plans/p.md' ? 'plan' : 'p.comments.json';
      for (const m of refused) expect(m).toMatchObject({ message: expect.stringContaining(told) });
    } finally {
      docs.close();
    }
  },
);

it('says that a plan is too large, and never shows or saves over it', async () => {
  const { root, client, messages, docs } = setup();
  try {
    const file = join(root, '.conduit', 'plans', 'p.md');
    mkdirSync(join(file, '..'), { recursive: true });
    const large = 'x'.repeat(MAX_DOCUMENT_BYTES + 1);
    writeFileSync(file, large);
    await client.post({ type: 'plan:load', root, slug: 'p' });
    await client.post({ type: 'plan:write', root, slug: 'p', base: null, markdown: 'new' });
    expect(messages.map((m) => m.type)).not.toContain('plan:comments');
    expect(messages.filter((m) => m.type === 'plan:error').length).toBeGreaterThan(0);
    expect(readFileSync(file, 'utf8')).toBe(large);
  } finally {
    docs.close();
  }
});

it('gives another device no documents of a protected folder, also not through a link', async () => {
  const { root, client, messages, docs } = setup();
  try {
    const secret = join(root, '.ssh');
    mkdirSync(join(secret, '.conduit'), { recursive: true });
    mkdirSync(join(root, 'project'));
    symlinkSync(join(secret, '.conduit'), join(root, 'project', '.conduit'), 'junction');
    for (const folder of [secret, join(root, 'project')]) {
      await client.post({ type: 'plan:load', root: folder, slug: 'p' });
      expect(messages.map((m) => m.type)).not.toContain('plan:doc');
    }
    mkdirSync(join(root, 'open'));
    await client.post({ type: 'plan:load', root: join(root, 'open'), slug: 'p' });
    expect(messages.map((m) => m.type)).toContain('plan:doc');
  } finally {
    docs.close();
  }
});

it('sends no plan from before a write after it, when the write came while the plan was read', async () => {
  const { root, client, messages, docs } = setup();
  const writer = docs.open({ who: 'local', roots: () => [root], allow: () => true, emit() {} });
  const plan = { root, slug: 'p' };
  try {
    await writer.post({ type: 'plan:write', ...plan, base: null, markdown: 'first' });
    messages.length = 0;
    const [read, reading] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    held = { read: read.promise, reading: reading.resolve };
    const loaded = client.post({ type: 'plan:load', ...plan });
    await reading.promise;
    await writer.post({ type: 'plan:write', ...plan, base: 'first', markdown: 'second' });
    held = undefined;
    read.resolve();
    await loaded;
    const texts = messages.flatMap((m) => (m.type === 'plan:doc' ? [m.markdown] : []));
    expect(texts).toEqual(['second', 'second']);
  } finally {
    docs.close();
  }
});

it.each([
  { change: 'adds a comment', remove: false, reads: 2 },
  { change: 'changes nothing', remove: true, reads: 1 },
])(
  'reads a plan $reads time(s) when a comment message that $change comes while it is read',
  async ({ remove, reads }) => {
    const { root, client, messages, docs } = setup();
    const writer = docs.open({ who: 'local', roots: () => [root], allow: () => true, emit() {} });
    const plan = { root, slug: 'p' };
    const comment = {
      id: 'c1',
      author: 'human',
      text: 'Note',
      anchor: { index: 0, hash: 'h', snippet: 'first' },
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
    };
    try {
      await writer.post({ type: 'plan:write', ...plan, base: null, markdown: 'first' });
      const [read, reading] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      held = { read: read.promise, reading: reading.resolve };
      plansRead = 0;
      const loaded = client.post({ type: 'plan:load', ...plan });
      await reading.promise;
      const patch = remove ? { type: 'delete', id: 'none' } : { type: 'add', comment };
      await writer.post({ type: 'plan:setComments', ...plan, patch });
      held = undefined;
      read.resolve();
      await loaded;
      expect(plansRead).toBe(reads);
      const last = messages.findLast((m) => m.type === 'plan:comments' && m.origin === 'load');
      expect(last).toMatchObject({ comments: { comments: remove ? [] : [{ id: 'c1' }] } });
    } finally {
      held = undefined;
      docs.close();
    }
  },
);

it('looks up each folder once, however many there are', () => {
  const base = testTempDir('many-');
  const roots = Array.from({ length: 40 }, (_, i) => join(base, `p${i}`));
  for (const root of roots) mkdirSync(root);
  const docs = createDocuments();
  const real = vi.spyOn(realpathSync, 'native');
  try {
    const client = docs.open({
      who: { via: 'client', person: 'reader', device: 'other' },
      roots: () => roots,
      allow: () => true,
      emit() {},
    });
    real.mockClear();
    client.sync();
    // A folder and its plans, which have to be looked for level by level where there are none.
    expect(real.mock.calls.length).toBeLessThanOrEqual(roots.length * 5);
  } finally {
    real.mockRestore();
    docs.close();
  }
});

it('refuses guest writes under a protected path and lets the owner write through a shared .conduit folder', async () => {
  const { root, outside, client, docs, messages } = setup();
  try {
    const blocked = join(root, '.codex');
    mkdirSync(blocked);
    await client.post({
      type: 'plan:write',
      root: blocked,
      slug: 'a',
      base: null,
      markdown: 'text',
    });
    expect(existsSync(join(blocked, '.conduit'))).toBe(false);
    expect(messages.at(-1)).toMatchObject({ type: 'plan:error' });
    symlinkSync(outside, join(root, '.conduit'), 'junction');
    const emit = vi.fn();
    const local = docs.open({ who: 'local', roots: () => [root], allow: () => true, emit });
    await local.post({ type: 'plan:write', root, slug: 'a', base: null, markdown: 'text' });
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'plan:doc', origin: 'write-ack' }),
    );
    expect(readFileSync(join(outside, 'plans', 'a.md'), 'utf8')).toBe('text');
  } finally {
    docs.close();
  }
});
it('answers both pending and queued comment saves when permission expires', async () => {
  const { root, docs } = setup();
  let write = true;
  const emit = vi.fn();
  const guest = docs.open({
    who: { via: 'client', person: 'guest', device: 'd' },
    roots: () => [root],
    allow: (a) => a !== 'files.write' || write,
    emit,
  });
  const request = {
    type: 'plan:setComments',
    root,
    slug: 'example',
    patch: { type: 'delete', id: 'gone' },
  };
  try {
    const fs = await import('@conduit/node-support/workbench/conduit-fs');
    const read = vi.spyOn(fs, 'readPlanComments');
    const a = guest.post(request),
      b = guest.post(request);
    write = false;
    await Promise.all([a, b]);
    expect(read).toHaveBeenCalledOnce();
    read.mockRestore();
    expect(emit.mock.calls.map(([m]) => m.type)).toEqual(['plan:error', 'plan:error']);
  } finally {
    docs.close();
  }
});
