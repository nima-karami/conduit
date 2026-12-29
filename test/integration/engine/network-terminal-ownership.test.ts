import { existsSync, readFileSync } from 'node:fs';
import { FrameKind } from '@conduit/workspace/contracts/frames';
import { expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { ServerAttention } from '../../../apps/engine/attention';
import { agentOf, soon, startEngine, workbench } from './network-engine';

const grid = { cols: 120, rows: 40 };

async function signedInTerminal(agentId = 'shell:sh') {
  const engine = await startEngine({ listen: true });
  const { client, machine, directory } = await engine.join();
  const created = await engine.call('sessions.create', { agentId, home: engine.work });
  const { sessionId } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(created).result;
  expect(await engine.call('sessions.start', { sessionId })).toMatchObject({
    result: { ok: true },
  });

  async function attach(peer = engine.cloud.connect(client)) {
    onTestFinished(() => {
      peer.close();
    });
    const channel = await vi.waitFor(() => peer.open(machine, 'terminal', sessionId), soon);
    const frames: unknown[] = [];
    channel.onMessage((text) => {
      frames.push(JSON.parse(text));
    });
    await channel.send(JSON.stringify({ t: 'attach', ...grid }));
    await vi.waitFor(
      () => expect(frames).toContainEqual(expect.objectContaining({ t: 'snapshot' })),
      soon,
    );
    return { frames, channel, peer };
  }
  const size = () => engine.services().runtime.lastSizeOf(sessionId);
  return { engine, client, machine, directory, sessionId, attach, size };
}

it('the first signed-in writable view adopts a session started without a pane', async () => {
  const terminal = await signedInTerminal();
  const { frames } = await terminal.attach();
  await vi.waitFor(
    () => expect(frames).toContainEqual(expect.objectContaining({ t: 'control', you: true })),
    soon,
  );
  await vi.waitFor(() => expect(terminal.size()).toEqual(grid), soon);
}, 45000);

it('the first picture already has the size of the window that opens the terminal', async () => {
  const terminal = await signedInTerminal();
  // FakeHc takes a resize without changing the size that it reports to the next attachment.
  const { runtime } = terminal.engine.services();
  const backing = terminal.engine.fake.terminals.find(
    (t) => t.labels['conduit.session'] === terminal.sessionId,
  );
  const resized = vi.spyOn(runtime, 'resize').mockImplementationOnce((_, size) => {
    Object.assign(backing ?? {}, size);
    terminal.engine.fake.print(terminal.sessionId, 'redrawn');
  });
  const { frames } = await terminal.attach();
  expect(resized).toHaveBeenCalledWith(terminal.sessionId, grid);
  expect(frames[0]).toMatchObject({ t: 'snapshot', ...grid });
}, 45000);

it('keys sent before the first picture arrive once and in order', async () => {
  const terminal = await signedInTerminal();
  const peer = terminal.engine.cloud.connect(terminal.client);
  onTestFinished(() => {
    peer.close();
  });
  const channel = await vi.waitFor(
    () => peer.open(terminal.machine, 'terminal', terminal.sessionId),
    soon,
  );
  const frames: string[] = [];
  channel.onMessage((text) => {
    frames.push(JSON.parse(text).t);
  });
  const send = (body: object) => channel.send(JSON.stringify(body));
  await Promise.all([
    send({ t: 'attach', ...grid }),
    ...['one ', 'two ', 'three'].map((data) => send({ t: 'input', data })),
  ]);
  const typed = () =>
    terminal.engine.fake.frames
      .filter(({ kind }) => kind === FrameKind.Data)
      .map(({ payload }) => Buffer.from(payload).toString())
      .join('');
  await vi.waitFor(() => expect(typed()).toContain('one two three'), soon);
  expect(typed().split('one')).toHaveLength(2);
  expect(frames).not.toContain('refused');
}, 45000);

it('a local app resize does not displace the signed-in controller grid', async () => {
  const terminal = await signedInTerminal();
  await terminal.attach();
  await vi.waitFor(() => expect(terminal.size()).toEqual(grid), soon);
  await terminal.engine.call('term.resize', { sessionId: terminal.sessionId, cols: 80, rows: 24 });
  expect(terminal.size()).toEqual(grid);
}, 45000);

it('a signed-in reconnect receives the grid and control before sending a resize', async () => {
  const terminal = await signedInTerminal();
  const first = await terminal.attach();
  await vi.waitFor(() => expect(terminal.size()).toEqual(grid), soon);
  // FakeHc records resize frames without updating the next attachment's reported PTY size.
  const backing = terminal.engine.fake.terminals.find(
    (t) => t.labels['conduit.session'] === terminal.sessionId,
  );
  expect(backing).toBeDefined();
  Object.assign(backing ?? {}, grid);
  first.channel.close('machine_offline');
  const second = await terminal.attach();
  await vi.waitFor(() => {
    expect(second.frames).toContainEqual(expect.objectContaining({ t: 'snapshot', ...grid }));
    expect(second.frames).toContainEqual(expect.objectContaining({ t: 'control', you: true }));
  }, soon);
}, 45000);

it('closing the last signed-in view leaves the same terminal running for the next view', async () => {
  const terminal = await signedInTerminal();
  const first = await terminal.attach();
  const second = await terminal.attach(first.peer);
  const session = terminal.sessionId;
  const running = () =>
    terminal.engine
      .services()
      .core.snapshot()
      .sessions.find(({ id }) => id === session);
  const backing = () =>
    terminal.engine.fake.terminals.find((t) => t.labels['conduit.session'] === session);
  const original = backing();
  expect(original).toBeDefined();
  first.channel.close();
  await vi.waitFor(() => {
    expect(second.frames).toContainEqual({ t: 'control', person: null, you: false });
  }, soon);
  await second.channel.send(JSON.stringify({ t: 'take' }));
  await vi.waitFor(() => {
    expect(second.frames).toContainEqual(expect.objectContaining({ t: 'control', you: true }));
  }, soon);
  const marker = 'still attached';
  await second.channel.send(JSON.stringify({ t: 'input', data: marker }));
  await vi.waitFor(() => {
    expect(
      terminal.engine.fake.frames.map((frame) => Buffer.from(frame.payload).toString()).join(''),
    ).toContain(marker);
  }, soon);
  second.channel.close();
  expect(running()?.status).toBe('running');
  await terminal.attach(first.peer);
  expect(backing()).toBe(original);
}, 45000);

it('signed-in MCP input leaves the remote controller grid in place', async () => {
  const terminal = await signedInTerminal('cli:claude');
  await terminal.attach();
  await vi.waitFor(() => expect(terminal.size()).toEqual(grid), soon);
  const caller = await startEngine({ listen: true, beside: terminal.engine });
  await caller.join();
  const agent = await agentOf(caller);
  const text = 'Keep the grid';
  const response = await agent.call('send_input', {
    session: `${terminal.sessionId}@${terminal.machine}`,
    text,
  });
  expect(response).toMatchObject({ structuredContent: { sent_chars: text.length } });
  expect(
    terminal.engine.fake.frames.map((f) => Buffer.from(f.payload).toString()).join(''),
  ).toContain(text);
  expect(terminal.size()).toEqual(grid);
}, 45000);

it('publishes an attention-only completion to the signed-in directory', async () => {
  const subscribed = vi.spyOn(ServerAttention.prototype, 'onChange');
  onTestFinished(() => {
    subscribed.mockRestore();
  });
  const terminal = await signedInTerminal();
  const reader = await startEngine({ beside: terminal.engine });
  const { directory } = await reader.join();
  const row = async () =>
    (await directory()).sessions.find((s) => s.session === terminal.sessionId);
  const turns = async () => (await row())?.turns;
  await vi.waitFor(async () => expect(await turns()).toBe(0), soon);
  const attention = terminal.engine.services().attention;
  const listeners = vi.spyOn(attention, 'statusOf').mockReturnValue({
    busy: false,
    // A run that ended unseen: the sidebar says Done for it, and the bell counts it nowhere.
    needsAttention: true,
    completedRun: true,
    attentionReason: null,
    completions: 1,
  });
  onTestFinished(() => {
    listeners.mockRestore();
  });
  for (const [index, [notify]] of subscribed.mock.calls.entries()) {
    if (subscribed.mock.contexts[index] === attention) notify();
  }
  await vi.waitFor(async () => expect(await turns()).toBe(1), soon);
  expect((await row())?.state).toBe('idle');
}, 45000);

it('auto-resume writes Continue without taking the signed-in terminal grid', async () => {
  const terminal = await signedInTerminal('cli:claude');
  await terminal.attach();
  await vi.waitFor(() => expect(terminal.size()).toEqual(grid), soon);
  const { engine, sessionId } = terminal;
  const domain = engine.services().domain;
  domain.hookPost(sessionId, {
    conduitHook: 1,
    token: 'fixture',
    event: 'StatusLine',
    payload: {
      rate_limits: {
        five_hour: { used_percentage: 100, resets_at: Math.floor(Date.now() / 1000) + 60 },
      },
    },
  });
  domain.hookPost(sessionId, {
    conduitHook: 1,
    token: 'fixture',
    event: 'StopFailure',
    payload: { hook_event_name: 'StopFailure', error: 'rate_limit' },
  });
  expect(domain.snapshot().timers.jobs).toContainEqual(
    expect.objectContaining({
      sessionId,
      trigger: expect.objectContaining({ kind: 'limit-reset' }),
    }),
  );
  await engine.call('timers.test', { op: 'advance', ms: 200000 });
  await vi.waitFor(
    () =>
      expect(
        engine.fake.frames.map((frame) => Buffer.from(frame.payload).toString()).join(''),
      ).toContain('Continue'),
    soon,
  );
  expect(terminal.size()).toEqual(grid);
}, 45000);

it('stages images only for the signed-in controller and clears them when its session ends', async () => {
  const terminal = await signedInTerminal();
  const { engine, machine, sessionId } = terminal;
  const { peer, channel, frames } = await terminal.attach();
  await vi.waitFor(
    () => expect(frames).toContainEqual(expect.objectContaining({ t: 'control', you: true })),
    soon,
  );
  const work = await workbench(peer, machine);
  const base64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const text = Buffer.from('a text attachment');
  const binary = Buffer.from([0, 255, 4, 192]);
  const files = [
    { name: 'paste.png', base64 },
    { name: "notes 'draft'.txt", base64: text.toString('base64') },
    { name: '../binary.dat', base64: binary.toString('base64') },
  ];
  const guest = engine.cloud.person('Viewer');
  engine.cloud.addMember(engine.owner.network, guest.id);
  engine.cloud.setGrants([
    {
      by: engine.owner.id,
      network: engine.owner.network,
      to: guest.id,
      agentsToo: false,
      level: 'view',
      on: { kind: 'session', machine, session: sessionId },
    },
  ]);
  const viewer = engine.cloud.connect(await engine.cloud.device(guest.id, 'client'));
  onTestFinished(() => viewer.close());
  const watching = await workbench(viewer, machine);
  expect(await watching.ask('pasteFiles', sessionId, files)).not.toHaveProperty('value');
  expect(await work.ask('pasteFiles', 'wrong-session', files)).not.toHaveProperty('value');
  const reply = await work.ask('pasteFiles', sessionId, files);
  const [file, note, blob] = z.object({ value: z.array(z.string()).length(3) }).parse(reply).value;
  expect(readFileSync(file)).toEqual(Buffer.from(base64, 'base64'));
  expect(note).toMatch(/notes 'draft'\.txt$/);
  expect(blob).toMatch(/binary\.dat$/);
  expect(readFileSync(note)).toEqual(text);
  expect(readFileSync(blob)).toEqual(binary);
  expect([file, note, blob].map((path) => path.replace(/[/\\][^/\\]+$/, ''))).toEqual(
    Array(3).fill(file.replace(/[/\\][^/\\]+$/, '')),
  );
  await channel.send(JSON.stringify({ t: 'input', data: file }));
  await vi.waitFor(
    () =>
      expect(engine.fake.frames.map((f) => Buffer.from(f.payload).toString()).join('')).toContain(
        file,
      ),
    soon,
  );
  await engine.call('sessions.remove', { sessionId });
  await vi.waitFor(() => expect([file, note, blob].some(existsSync)).toBe(false), soon);
}, 45000);

it('takes a remote terminal’s colours and cell size from someone who may type, not from a viewer', async () => {
  const { engine, machine, sessionId, attach } = await signedInTerminal();
  const { peer } = await attach();
  const work = await workbench(peer, machine);
  const guest = engine.cloud.person('Viewer');
  engine.cloud.addMember(engine.owner.network, guest.id);
  engine.cloud.setGrants([
    {
      by: engine.owner.id,
      network: engine.owner.network,
      to: guest.id,
      agentsToo: false,
      level: 'view',
      on: { kind: 'session', machine, session: sessionId },
    },
  ]);
  const viewer = engine.cloud.connect(await engine.cloud.device(guest.id, 'client'));
  onTestFinished(() => viewer.close());
  const watching = await workbench(viewer, machine);
  const facts = { fg: '#eeeeee', bg: '#101010', cursor: '#ff00ff', cell: [9, 18] };
  const given = () =>
    engine.fake.frames
      .filter((frame) => frame.kind === FrameKind.Facts)
      .map((frame) => JSON.parse(Buffer.from(frame.payload).toString()));

  await watching.post({ type: 'term:facts', sessionId, facts: { ...facts, bg: '#bad000' } });
  await work.post({ type: 'term:facts', sessionId, facts: { ...facts, fg: 5 } });
  await work.post({ type: 'term:facts', sessionId, facts });
  await vi.waitFor(() => expect(given()).toContainEqual(facts), soon);
  // Answered in turn, so the viewer's message has been dealt with.
  await watching.ask('pasteFiles', sessionId, []);
  expect(given()).toEqual([facts]);
}, 45000);
