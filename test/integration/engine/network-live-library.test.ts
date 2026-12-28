import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { libraryChange, libraryVersion, treeEntry } from '@conduit/protocol/network/library';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { client as dashboardLibrary } from '../../../packages/client/dashboard/library/data';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import { enrollTestPasskey } from './live-network-passkey';
import { agentOf, connectAgent, soon, startNetworkEngine, workbench } from './network-engine';

const result = z.object({ ok: z.literal(true), value: z.unknown() });
const wireFailure = (error: string) => ({ ok: false, error });
const structure = z.object({ structuredContent: z.looseObject({}) });
const publicPath = 'notes/team/code-review/SKILL.md';
const privatePath = 'notes/private/owner.md';
const proposedFile = (path: string, text: string, previous: string | null = null) =>
  ({ kind: 'put', path, content: { text }, previous }) as const;

type User = Awaited<ReturnType<Awaited<ReturnType<typeof startLiveNetworkCloud>>['user']>>;
async function inviteMember(alice: User, sam: User) {
  const role = unwrap(
    await alice.api.call('GET networks/:id/roles', { params: { id: alice.network } }),
  ).find(({ name }) => name === 'Member');
  if (!role) throw Error('No Member role');
  const invitation = unwrap(
    await alice.api.call('POST networks/:id/invites', {
      params: { id: alice.network },
      body: { role: role.id, email: sam.email, shares: [] },
    }),
  );
  const invite = new URL(invitation.url).pathname.split('/').at(-1);
  if (!invite) throw Error('No invitation token');
  unwrap(
    await sam.api.call('POST invites/:token/answer', {
      params: { token: invite },
      body: { accept: true },
    }),
  );
}

it('validates approval against the exact Library change and serves it to two live Engines', async () => {
  const realNow = Date.now;
  let elapsed = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed);
  onTestFinished(() => clock.mockRestore());
  const uploads: string[] = [];
  const collectionWrites: number[] = [];
  const live = await startLiveNetworkCloud({
    modules: [
      () => ({
        migrations: [],
        async close() {},
        register(app) {
          app.addHook('preValidation', async ({ method, url, body }) => {
            if (method === 'POST' && /^\/v2\/library\/[^/]+\/changes$/.test(url))
              uploads.push(JSON.stringify(body));
          });
          app.addHook('onResponse', async ({ method, url }, reply) => {
            if (method === 'PUT' && /^\/v2\/library\/[^/]+\/collections\/[^/]+$/.test(url))
              collectionWrites.push(reply.statusCode);
          });
        },
      }),
    ],
  });
  const { origin } = live;
  const alice = await live.user('Alice');
  const sam = await live.user('Sam');
  const { network } = alice;
  const http = async (cookie: string, route: string, body?: unknown) => {
    const split = route.indexOf(' ');
    const response = await fetch(`${origin}/v2/${route.slice(split + 1)}`, {
      method: route.slice(0, split),
      headers: { cookie, origin, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return response.json();
  };
  const library = (cookie: string) => (route: string, body?: unknown) =>
    http(cookie, route.replace(' ', ` library/${network}/`), body);
  const owner = library(alice.cookie);
  const member = library(sam.cookie);
  await inviteMember(alice, sam);

  const a = await startNetworkEngine(origin, { listen: true });
  live.beforeClose(a.stop);
  const ownerMachine = await enrollEngine(a, origin, alice.api);
  const key = await enrollTestPasskey(origin, alice.cookie);

  const collection = randomUUID();
  expect(
    await owner(`PUT collections/${collection}`, {
      id: collection,
      name: 'Team notes',
      paths: ['notes/team'],
      agentRoles: ['lead'],
      spaces: [],
      people: [{ id: sam.id, level: 'read-propose', agentsToo: true }],
    }),
  ).toMatchObject({ ok: true });

  const privateCollection = randomUUID();
  expect(
    await owner(`PUT collections/${privateCollection}`, {
      id: privateCollection,
      name: 'Owner notes',
      paths: ['notes/private'],
      agentRoles: ['lead'],
      spaces: [],
      people: [],
    }),
  ).toMatchObject({ ok: true });
  async function submit(base: number, files: unknown[]) {
    const reply = await owner('POST changes', {
      id: randomUUID(),
      base,
      files,
      reason: 'Owner edit',
    });
    return libraryChange.parse(result.parse(reply).value);
  }
  const optionsFor = async (id: string) =>
    z
      .object({ options: z.unknown() })
      .parse(result.parse(await owner(`POST changes/${id}/approve-options`, {})).value).options;
  const approve = async (id: string) => {
    const assertion = key.assertion(await optionsFor(id));
    return libraryVersion.parse(
      result.parse(await owner(`POST changes/${id}/approve`, { assertion })).value,
    );
  };
  const seed = await submit(0, [
    proposedFile(publicPath, 'Initial team instructions'),
    proposedFile(privatePath, 'Owner-only instructions'),
  ]);
  const version = await approve(seed.id);

  const b = await startNetworkEngine(origin, { listen: true });
  live.beforeClose(b.stop);
  const memberMachine = await enrollEngine(b, origin, sam.api);
  const aliceAgent = await agentOf(a);
  const samAgent = await agentOf(b);
  const use = async (agent: typeof aliceAgent, name: string, args: object) =>
    structure.parse(await agent.call(name, { network, ...args })).structuredContent;
  const read = (agent: typeof aliceAgent, path: string) => use(agent, 'read_library', { path });
  await vi.waitFor(async () => {
    expect(await read(aliceAgent, publicPath)).toMatchObject({
      text: 'Initial team instructions',
      version: version.n,
    });
    expect(await read(samAgent, publicPath)).toMatchObject({
      text: 'Initial team instructions',
      version: version.n,
    });
  }, soon);
  expect(await read(aliceAgent, privatePath)).toMatchObject({ text: 'Owner-only instructions' });
  expect(await read(samAgent, privatePath)).toHaveProperty('error');
  expect(await use(aliceAgent, 'browse_library', { path: 'notes/private' })).toMatchObject({
    entries: [expect.objectContaining({ path: privatePath })],
  });
  expect(await use(samAgent, 'browse_library', { path: 'notes/private' })).toMatchObject({
    entries: [],
  });
  expect(await use(samAgent, 'search_library', { query: 'Owner-only' })).toMatchObject({
    hits: [],
  });

  const tree = async (n: number) =>
    z.array(treeEntry).parse(result.parse(await owner(`GET versions/${n}/tree`)).value);
  const previous = (await tree(version.n)).find(({ path }) => path === publicPath)?.oid;
  if (!previous) throw Error('Missing team guide from the published tree');
  const acceptedId = randomUUID();
  expect(
    await use(samAgent, 'submit_library_proposal', {
      version: version.n,
      requestId: acceptedId,
      reason: 'Clarify the instructions',
      files: [proposedFile(publicPath, 'New team instructions', previous)],
    }),
  ).toMatchObject({ changeId: acceptedId, pending: true });
  expect(await member(`POST changes/${acceptedId}/approve-options`, {})).toMatchObject(
    wireFailure('no_access'),
  );

  const overlap = await submit(version.n, [
    proposedFile(publicPath, 'A competing update', previous),
  ]);
  const wrong = key.assertion(await optionsFor(overlap.id));
  expect(await owner(`POST changes/${acceptedId}/approve`, { assertion: wrong })).toMatchObject(
    wireFailure('no_access'),
  );
  expect(libraryVersion.parse(result.parse(await owner('GET current')).value).n).toBe(version.n);
  const startedAt = performance.now();
  const published = await approve(acceptedId);
  await vi.waitFor(
    async () => {
      for (const agent of [aliceAgent, samAgent])
        expect(await read(agent, publicPath)).toMatchObject({
          text: 'New team instructions',
          version: published.n,
        });
    },
    { timeout: 10_000, interval: 50 },
  );
  expect(performance.now() - startedAt).toBeLessThanOrEqual(10_000);
  expect(await owner(`POST changes/${overlap.id}/approve-options`, {})).toMatchObject(
    wireFailure('stale'),
  );
  expect(unwrap(await alice.api.call('GET directory')).machines).toContainEqual(
    expect.objectContaining({ id: ownerMachine, online: true }),
  );
  expect(unwrap(await sam.api.call('GET directory')).machines).toContainEqual(
    expect.objectContaining({ id: memberMachine, online: true }),
  );

  const prior = (await tree(published.n)).find(({ path }) => path === publicPath)?.oid;
  if (!prior) throw Error('Missing the updated guide');
  const refreshed = await submit(published.n, [proposedFile(publicPath, 'Rebased update', prior)]);
  const restored = await approve(refreshed.id);
  expect(restored).toMatchObject({ parent: published.n });

  const root = join(a.work, 'manual');
  const localFile = join(root, 'guide.md');
  const folderPath = 'Field manual/Docs/guide.md';
  const ignored = `excluded-${randomUUID()}`;
  const privateMark = randomUUID();
  const secret = `-----BEGIN PRIVATE KEY-----\n${privateMark}\n-----END PRIVATE KEY-----`;
  await mkdir(root);
  await writeFile(localFile, 'First connected version');
  await writeFile(join(root, 'ignored.md'), ignored);
  await writeFile(join(root, 'private.md'), secret);
  const local = 'c-00000042';
  expect(
    await a.call('library.save', {
      next: {
        rev: 0,
        collections: [
          {
            id: local,
            name: 'Field manual',
            sources: [
              {
                id: 's-00000042',
                name: 'Docs',
                kind: 'folder',
                path: root,
                exclude: ['ignored.md'],
              },
            ],
          },
        ],
        roleCollections: { lead: [local] },
      },
    }),
  ).toMatchObject({ result: { ok: true } });
  const editor = await workbench(alice.connect(), ownerMachine);
  const beforeConnect = collectionWrites.length;
  const preview = z
    .object({
      token: z.string(),
      name: z.string(),
      total: z.number(),
      agentRoles: z.array(z.string()),
      collection: z.object({ id: z.uuid(), name: z.string(), paths: z.array(z.string()) }),
      files: z.array(z.string()),
      excluded: z.array(z.object({ path: z.string(), reason: z.string() })),
    })
    .parse(result.parse(await editor.ask('library.folder', { network, existing: local })).value);
  expect(preview.files).toEqual([folderPath]);
  expect(preview.excluded).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: 'Field manual/Docs/ignored.md' }),
      { path: 'Field manual/Docs/private.md', reason: 'secret' },
    ]),
  );
  expect(collectionWrites).toHaveLength(beforeConnect);
  const [folderProposal] = await dashboardLibrary(alice.api, network).connectFolder(
    {
      async connect(request) {
        return z
          .array(libraryChange)
          .parse(result.parse(await editor.ask('library.connect', request)).value);
      },
      async status() {
        throw Error('The test expects a reply from the Engine.');
      },
    },
    preview,
    ['lead'],
    alice.id,
  );
  expect(collectionWrites.slice(beforeConnect)).toEqual([200]);
  expect(folderProposal.files).toEqual([proposedFile(folderPath, 'First connected version')]);
  expect(uploads.join('')).toContain('First connected version');
  for (const marker of [
    ignored,
    privateMark,
    ...[ignored, secret].map((content) => Buffer.from(content).toString('base64')),
  ])
    expect(uploads.join('')).not.toContain(marker);
  const folderVersion = await approve(folderProposal.id);
  await vi.waitFor(async () => {
    expect(await read(aliceAgent, folderPath)).toMatchObject({
      text: 'First connected version',
      version: folderVersion.n,
    });
  }, soon);
  const baseline = (await tree(folderVersion.n)).find(({ path }) => path === folderPath)?.oid;
  if (!baseline) throw Error('Missing the connected file');
  await writeFile(localFile, 'Unapproved local edit');
  const compete = await submit(folderVersion.n, [
    proposedFile(folderPath, 'Approved Cloud edit', baseline),
  ]);
  const conflict = await approve(compete.id);
  await vi.waitFor(async () => {
    expect(result.parse(await editor.ask('library.status', { network })).value).toMatchObject({
      folders: [expect.objectContaining({ state: 'conflict', conflicts: ['guide.md'] })],
    });
  }, soon);
  expect(await readFile(localFile, 'utf8')).toBe('Unapproved local edit');
  expect(
    result.parse(
      await owner(`GET versions/${conflict.n}/file?path=${encodeURIComponent(folderPath)}`),
    ).value,
  ).toEqual({ text: 'Approved Cloud edit' });
  await vi.waitFor(async () => {
    expect(await read(samAgent, publicPath)).toMatchObject({
      text: 'Rebased update',
      version: conflict.n,
    });
  }, soon);

  await live.stopCloud();
  const offline = await read(samAgent, publicPath);
  expect(offline).toMatchObject({
    text: 'Rebased update',
    version: conflict.n,
    lastUpdated: expect.any(Number),
  });
  const cachedAt = z.number().parse(offline.lastUpdated);
  const lifetime = 7 * 24 * 60 * 60 * 1_000;
  elapsed = cachedAt + lifetime - realNow() - 60_000;
  try {
    expect(await read(samAgent, publicPath)).toMatchObject({
      text: 'Rebased update',
      version: conflict.n,
      lastUpdated: cachedAt,
    });
    elapsed += 120_000;
    expect(await read(samAgent, publicPath)).toMatchObject({ error: { reason: 'expired' } });
  } finally {
    elapsed = 0;
  }
}, 120_000);

it('offers the space’s collection to its member’s agent and keeps the outsider unaware', async () => {
  const live = await startLiveNetworkCloud();
  const owner = await live.user('Alice');
  const member = await live.user('Sam');
  const outside = await live.user('Robin');
  await inviteMember(owner, member);
  await inviteMember(owner, outside);
  const network = owner.network;
  const key = await enrollTestPasskey(live.origin, owner.cookie);
  const library = dashboardLibrary(owner.api, network, async (options) => key.assertion(options));
  const space = unwrap(
    await owner.api.call('POST spaces', { body: { name: 'Reviewers', network } }),
  );
  const assigned = 'reviews/assigned.md';
  const privateFile = 'private/notes.md';
  const collection = {
    id: randomUUID(),
    name: 'Review notes',
    paths: ['reviews'],
    people: [],
    agentRoles: ['lead'],
    spaces: [],
  };
  await library.save(collection);
  await library.save({
    ...collection,
    id: randomUUID(),
    name: 'Private notes',
    paths: ['private'],
  });
  await library.approveShown(
    await library.submit(
      0,
      [
        proposedFile(assigned, 'Only space members receive this note.'),
        proposedFile(privateFile, 'The owner keeps this note.'),
      ],
      'Publish the review notes',
      randomUUID(),
    ),
  );
  const peers = await Promise.all(
    [member, outside].map(async (user) => {
      const engine = await startNetworkEngine(live.origin, { listen: true });
      live.beforeClose(engine.stop);
      await enrollEngine(engine, live.origin, user.api);
      return { engine, agent: await agentOf(engine) };
    }),
  );
  const agentCall = async (
    agent: Awaited<ReturnType<typeof agentOf>>,
    name: string,
    args: object,
  ) => structure.parse(await agent.call(name, { network, ...args })).structuredContent;
  const read = (agent: Awaited<ReturnType<typeof agentOf>>, path: string) =>
    agentCall(agent, 'read_library', { path });
  for (const peer of peers) expect(await read(peer.agent, assigned)).toHaveProperty('error');
  unwrap(
    await owner.api.call('PUT spaces/:id/people', {
      params: { id: space.id },
      body: { people: [member.id] },
    }),
  );
  await library.save({ ...collection, spaces: [space.id] });
  const [{ engine, agent: outsideTheSpace }, { agent: excluded }] = peers;
  const { result } = z.object({ result: z.object({ sessionId: z.string() }) }).parse(
    await engine.call('sessions.create', {
      agentId: 'cli:claude',
      home: engine.work,
      space: space.id,
      confirm: { guests: [owner.id], rules: [] },
    }),
  );
  await engine.call('sessions.start', result);
  const included = await connectAgent(engine, result.sessionId);
  await vi.waitFor(
    async () => {
      expect(await read(included, assigned)).toMatchObject({
        text: 'Only space members receive this note.',
      });
    },
    { timeout: 10_000, interval: 650 },
  );
  expect(await read(outsideTheSpace, assigned)).toHaveProperty('error');
  expect(await read(included, privateFile)).toHaveProperty('error');
  expect(await read(excluded, assigned)).toHaveProperty('error');
  expect(await agentCall(excluded, 'browse_library', { path: 'reviews' })).toMatchObject({
    entries: [],
  });
  expect(await agentCall(excluded, 'search_library', { query: 'space members' })).toMatchObject({
    hits: [],
  });
}, 90_000);

it('waits for the machine owner before applying a changed hook and publishes a reviewed skill', async () => {
  const live = await startLiveNetworkCloud();
  const alice = await live.user('Alice');
  const sam = await live.user('Sam');
  await inviteMember(alice, sam);
  const network = alice.network;
  const role = unwrap(
    await alice.api.call('POST networks/:id/roles', {
      params: { id: network },
      body: {
        name: 'Reviewer',
        maxLevel: 'control',
        permissions: ['library.approve', 'library.propose', 'machines.bring'],
      },
    }),
  );
  unwrap(
    await alice.api.call('PATCH networks/:id/people/:person', {
      params: { id: network, person: sam.id },
      body: { role: role.id },
    }),
  );
  const a = await startNetworkEngine(live.origin, { listen: true });
  live.beforeClose(a.stop);
  await mkdir(join(a.userData, '.claude'));
  const ownerSettings = join(a.userData, '.claude', 'settings.json');
  await writeFile(ownerSettings, '{ "preferredNotifChannel": "terminal_bell" }');
  const home = await enrollEngine(a, live.origin, alice.api);
  const ownerKey = await enrollTestPasskey(live.origin, alice.cookie);
  const owner = dashboardLibrary(alice.api, network, async (options) =>
    ownerKey.assertion(options),
  );
  const ownerLocal = a.services().networkLibrary?.machine('local');
  if (!ownerLocal) throw Error('Missing Library machine');
  const skill = 'skills/code-review/SKILL.md';
  const manifest = 'materialization.json';
  await owner.save({
    id: randomUUID(),
    name: 'Shared review skill',
    paths: [skill, manifest],
    spaces: [],
    agentRoles: ['lead'],
    people: [{ id: sam.id, agentsToo: true, level: 'read-propose' }],
  });
  const skillText = (body: string) =>
    `---\nname: code-review\ndescription: Review code before sharing it.\n---\n${body}`;
  const settings = (command?: string) =>
    JSON.stringify({
      claude: [
        { kind: 'block', text: 'Review code before sharing it.' },
        ...(command
          ? [
              {
                kind: 'key',
                path: ['hooks'],
                value: { Stop: [{ hooks: [{ type: 'command', command }] }] },
              },
            ]
          : []),
      ],
    });
  const baseline = await owner.submit(
    0,
    [proposedFile(manifest, settings()), proposedFile(skill, skillText('Review the diff.'))],
    'Seed the review skill',
    randomUUID(),
  );
  await owner.approveShown(baseline);
  async function confirm() {
    const preview = await ownerLocal?.().preview({ network, choices: [] });
    if (!preview) throw Error('Missing Library settings preview');
    await ownerLocal?.().confirm({ network, token: preview.token, choices: [] });
  }
  await vi.waitFor(confirm, soon);
  const original = await owner.load();
  const [manifestBefore, skillBefore] = [manifest, skill].map(
    (path) => original.entries.find((entry) => entry.path === path)?.oid,
  );
  if (!original.head || !manifestBefore || !skillBefore) throw Error('Missing published baseline');
  const b = await startNetworkEngine(live.origin, { listen: true, includeCodex: true });
  live.beforeClose(b.stop);
  await enrollEngine(b, live.origin, sam.api);
  const agent = await agentOf(b, 'cli:codex');
  expect(b.services().domain.sessions.get(agent.session)?.agentId).toBe('cli:codex');
  const reviewerKey = await enrollTestPasskey(live.origin, sam.cookie);
  const reviewer = dashboardLibrary(sam.api, network, async (options) =>
    reviewerKey.assertion(options),
  );
  const peer = alice.connect();
  const notices = vi.fn();
  peer.onEvent(notices);
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const readSkill = () => agent.call('read_library', { network, path: skill });
  await vi.waitFor(
    async () =>
      expect(await readSkill()).toMatchObject({
        structuredContent: { text: skillText('Review the diff.') },
      }),
    { ...soon, interval: 500 },
  );

  expect(await agent.call('browse_library', { network, path: 'skills/code-review' })).toMatchObject(
    {
      structuredContent: { entries: [expect.objectContaining({ path: skill })] },
    },
  );

  const diffText = skillText('Review the diff and name the lines affected.');
  const id = randomUUID();
  const firstHook = 'echo first approved hook';
  expect(
    await agent.call('submit_library_proposal', {
      network,
      requestId: id,
      reason: 'Improve code review',
      version: original.head.n,
      files: [
        proposedFile(skill, diffText, skillBefore),
        proposedFile(manifest, settings(firstHook), manifestBefore),
      ],
    }),
  ).toMatchObject({ structuredContent: { changeId: id, pending: true } });
  await vi.waitFor(
    () =>
      expect(notices).toHaveBeenCalledWith(
        expect.objectContaining({
          t: 'library',
          network,
          change: id,
        }),
      ),
    soon,
  );
  expect(unwrap(await alice.api.library(network, 'GET pending-approvals')).rows).toEqual([
    { id, title: 'code-review' },
  ]);
  const proposal = await reviewer.change(id);
  expect(await reviewer.diff(proposal)).toContainEqual(
    expect.objectContaining({
      path: skill,
      before: skillText('Review the diff.'),
      after: diffText,
    }),
  );
  expect(await readSkill()).toMatchObject({
    structuredContent: { text: skillText('Review the diff.'), version: original.head.n },
  });
  await reviewer.approveShown(proposal);
  const published = await owner.load();
  expect(published.head).toMatchObject({ approvedBy: sam.id, parent: original.head.n });
  expect(unwrap(await alice.api.library(network, 'GET pending-approvals')).rows).toEqual([]);
  await vi.waitFor(
    async () => {
      expect(await owner.machines()).toContainEqual(
        expect.objectContaining({
          machine: home,
          harness: 'claude',
          state: 'waiting',
          version: original.head?.n,
        }),
      );
      expect(await readSkill()).toMatchObject({
        structuredContent: { text: diffText, version: published.head?.n },
      });
    },
    { ...soon, interval: 500 },
  );
  expect(JSON.parse(await readFile(ownerSettings, 'utf8'))).toEqual({
    preferredNotifChannel: 'terminal_bell',
  });
  await confirm();
  expect(await readFile(ownerSettings, 'utf8')).toContain(firstHook);

  const nextBefore = published.entries.find(({ path }) => path === manifest)?.oid;
  if (!published.head || !nextBefore) throw Error('Missing the approved manifest');
  const nextHook = 'echo machine owner approved this hook';
  await owner.approveShown(
    await owner.submit(
      published.head.n,
      [proposedFile(manifest, settings(nextHook), nextBefore)],
      'Update the hook',
      randomUUID(),
    ),
  );
  await vi.waitFor(async () => {
    const applied = await readFile(ownerSettings, 'utf8');
    expect(applied).toContain(nextHook);
    expect(applied).toContain('terminal_bell');
    expect(applied).not.toContain(firstHook);
  }, soon);
}, 90_000);

it('refreshes a connected approver if an edit to the same role removes Library approval', async () => {
  const live = await startLiveNetworkCloud();
  const alice = await live.user('Alice');
  const sam = await live.user('Sam');
  await inviteMember(alice, sam);
  const network = alice.network;
  const roleDraft = {
    name: 'Reviewer',
    maxLevel: 'control' as const,
    permissions: ['library.approve' as const],
  };
  const role = unwrap(
    await alice.api.call('POST networks/:id/roles', {
      params: { id: network },
      body: roleDraft,
    }),
  );
  unwrap(
    await alice.api.call('PATCH networks/:id/people/:person', {
      params: { id: network, person: sam.id },
      body: { role: role.id },
    }),
  );
  const library = dashboardLibrary(alice.api, network);
  await library.save({
    id: randomUUID(),
    name: 'Shared',
    paths: ['shared'],
    agentRoles: [],
    spaces: [],
    people: [{ id: sam.id, level: 'read', agentsToo: false }],
  });
  const entry = await library.submit(
    0,
    [proposedFile('shared/guide.md', 'Proposal')],
    '',
    randomUUID(),
  );
  const peer = sam.connect();
  const events = vi.fn();
  peer.onEvent(events);
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const before = unwrap(await sam.api.call('GET directory'));
  const accessBefore = Number(
    live.cloud.ctx.db.prepare('SELECT access FROM revisions').get()?.access,
  );
  expect(unwrap(await sam.api.library(network, 'GET pending-approvals')).rows).toEqual([
    { id: entry.id, title: 'guide.md' },
  ]);
  unwrap(
    await alice.api.call('PUT networks/:id/roles/:role', {
      params: { id: network, role: role.id },
      body: { ...roleDraft, revision: role.revision, permissions: [] },
    }),
  );
  expect(await sam.api.library(network, 'GET pending-approvals')).toMatchObject({
    ok: false,
    error: 'no_access',
  });
  await vi.waitFor(
    () => {
      expect(
        events.mock.calls.some(
          ([event]) =>
            (event.t === 'access' && event.revision > accessBefore) ||
            (event.t === 'directory' && event.to > before.revision),
        ),
      ).toBe(true);
    },
    { timeout: 3500, interval: 25 },
  );
}, 60_000);

it('brings a new version and a removed collection by announcement, and what an announcement missed on reconnect', async () => {
  const connections = new Set<Socket>();
  let announcing = true;
  const live = await startLiveNetworkCloud({
    modules: [
      (ctx) => {
        const { notify } = ctx;
        ctx.notify = (device, event) => {
          if (announcing || event.t !== 'library') notify(device, event);
        };
        return {
          migrations: [],
          async close() {},
          register(app) {
            app.server.on('connection', (socket) => {
              connections.add(socket);
              socket.once('close', () => connections.delete(socket));
            });
          },
        };
      },
    ],
  });
  const { origin } = live;
  const alice = await live.user('Alice');
  const sam = await live.user('Sam');
  const { network } = alice;
  await inviteMember(alice, sam);
  const key = await enrollTestPasskey(origin, alice.cookie);
  const owner = async (route: string, body?: unknown) => {
    const [method, path] = route.split(' ');
    const response = await fetch(`${origin}/v2/library/${network}/${path}`, {
      method,
      headers: { cookie: alice.cookie, origin, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return result.parse(await response.json()).value;
  };
  const publish = async (base: number, text: string, previous: string | null) => {
    const id = randomUUID();
    const files = [proposedFile(publicPath, text, previous)];
    await owner('POST changes', { id, base, files, reason: 'Edit' });
    const { options } = z
      .object({ options: z.unknown() })
      .parse(await owner(`POST changes/${id}/approve-options`, {}));
    const assertion = key.assertion(options);
    const { n } = libraryVersion.parse(await owner(`POST changes/${id}/approve`, { assertion }));
    const [entry] = z.array(treeEntry).parse(await owner(`GET versions/${n}/tree`));
    return { n, oid: entry.oid };
  };
  const collection = randomUUID();
  const share = (people: object[]) =>
    owner(`PUT collections/${collection}`, {
      id: collection,
      name: 'Team notes',
      paths: ['notes/team'],
      agentRoles: ['lead'],
      spaces: [],
      people,
    });
  const samReads = [{ id: sam.id, level: 'read', agentsToo: true }];
  await share(samReads);
  const first = await publish(0, 'One', null);

  const b = await startNetworkEngine(origin, { listen: true });
  live.beforeClose(b.stop);
  await enrollEngine(b, origin, sam.api);
  const agent = await agentOf(b);
  const read = async () =>
    structure.parse(await agent.call('read_library', { network, path: publicPath }))
      .structuredContent;
  // Far below the minute after which a machine asks by itself.
  const promptly = { timeout: 10_000, interval: 100 };
  await vi.waitFor(async () => expect(await read()).toMatchObject({ text: 'One' }), soon);

  const second = await publish(first.n, 'Two', first.oid);
  await vi.waitFor(async () => expect(await read()).toMatchObject({ text: 'Two' }), promptly);
  await share([]);
  await vi.waitFor(async () => expect(await read()).toHaveProperty('error'), promptly);
  await share(samReads);
  await vi.waitFor(async () => expect(await read()).toMatchObject({ text: 'Two' }), promptly);

  announcing = false;
  await publish(second.n, 'Three', second.oid);
  expect(await read()).toMatchObject({ text: 'Two' });
  for (const socket of connections) socket.destroy();
  await vi.waitFor(async () => expect(await read()).toMatchObject({ text: 'Three' }), promptly);
}, 60_000);
