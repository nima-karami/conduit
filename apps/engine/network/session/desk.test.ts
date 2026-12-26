import { setTimeout as delay } from 'node:timers/promises';
import { CONTROL_CHANNEL, FrameKind } from '@conduit/workspace/contracts/frames';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { sessionsOf, soon, startEngine } from '../../../../test/integration/engine/network-engine';

/** An agent runs at this computer, on screen in its window, and a guest with Control has its terminal open. */
async function sharedAgent(app: { control?: true }, initial: 'view' | 'control' = 'control') {
  const e = await startEngine();
  const { machine } = await e.join();
  const { result } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(await e.call('sessions.create', { agentId: 'cli:claude', home: e.work }));
  const session = result.sessionId;
  await e.call('sessions.start', result);
  await e.call('ui.presence', {
    windows: [
      {
        windowId: 1,
        focused: true,
        ready: true,
        visibleSessionIds: [session],
        ownedSessionIds: [session],
      },
    ],
    ...app,
  });
  await e.call('term.resize', { sessionId: session, cols: 80, rows: 24 });
  const guest = e.cloud.person('Guest');
  e.cloud.addMember(e.owner.network, guest.id);
  const grant = (level: 'view' | 'control') =>
    e.cloud.setGrants([
      {
        by: e.owner.id,
        network: e.owner.network,
        to: guest.id,
        agentsToo: false,
        level,
        on:
          initial === 'view'
            ? { kind: 'session', machine, session }
            : { kind: 'machine', id: machine },
      },
    ]);
  grant(initial);
  const peer = e.cloud.connect(await e.cloud.device(guest.id, 'client'));
  const heard: Record<string, unknown>[] = [];
  const ended = vi.fn();
  const channel = await vi.waitFor(async () => {
    const opened = await peer.open(machine, 'terminal', session);
    opened.onClose(ended);
    opened.onMessage((body) => {
      heard.push(JSON.parse(body));
    });
    await opened.send(JSON.stringify({ t: 'attach', cols: 100, rows: 30 }));
    await vi.waitFor(() => expect(heard.some((m) => m.t === 'control')).toBe(true));
    return opened;
  }, soon);
  const runs = () => sessionsOf(e).find((s) => s.id === session)?.runtime.generation ?? 0;
  /** Everything the agent's program was sent. */
  const typed = () =>
    e.fake.frames
      .filter((f) => f.channel !== CONTROL_CHANNEL && f.kind === FrameKind.Data)
      .map((f) => Buffer.from(f.payload).toString())
      .join('');
  return {
    e,
    guest,
    grant,
    heard,
    ended,
    say: (body: object) => channel.send(JSON.stringify(body)),
    here: (data: string) => e.call('term.input', { sessionId: session, generation: runs(), data }),
    command: async (command: object) => e.call('term.control', { sessionId: session, command }),
    told: () => e.emitTo.mock.calls.filter(([, type]) => type === 'term.control').map((c) => c[2]),
    typed,
    session,
  };
}

it("whoever has Control types to the agent, and this computer's window takes it back", async () => {
  const { guest, heard, say, here, command, told, typed, e, session } = await sharedAgent({
    control: true,
  });
  await say({ t: 'input', data: 'too early' });
  await vi.waitFor(
    () => expect(heard).toContainEqual({ t: 'refused', error: 'controlled_by_other' }),
    soon,
  );
  await say({ t: 'take' });
  await vi.waitFor(
    () => expect(heard).toContainEqual({ t: 'control', person: guest.id, you: true }),
    soon,
  );
  // A claim inside the size arbiter’s 500 ms transfer interval is deferred until after the next key.
  await delay(500);
  await e.call('term.resize', { sessionId: session, cols: 88, rows: 28, claim: true });
  await say({ t: 'input', data: 'from the guest' });
  await vi.waitFor(() => expect(typed()).toContain('from the guest'), soon);
  expect(typed()).not.toContain('too early');
  expect(told()).toContainEqual({
    sessionId: session,
    event: { t: 'control', person: guest.id, you: false },
  });

  await here('not mine now');
  await command({ t: 'take' });
  await here('from the desk');
  await vi.waitFor(() => expect(typed()).toContain('from the desk'), soon);
  expect(typed()).not.toContain('not mine now');
  await vi.waitFor(
    () => expect(heard.at(-1)).toEqual({ t: 'control', person: e.owner.id, you: false }),
    soon,
  );

  await say({ t: 'take' });
  await vi.waitFor(
    () =>
      expect(told().at(-1)).toEqual({
        sessionId: session,
        event: { t: 'asked', person: guest.id, until: expect.any(Number) },
      }),
    soon,
  );
  await command({ t: 'answer', person: guest.id, allow: true });
  await say({ t: 'input', data: 'once more' });
  await vi.waitFor(() => expect(typed()).toContain('once more'), soon);
  await expect(command({ t: 'answer', person: guest.id })).rejects.toMatchObject({
    kind: 'invalid',
  });
}, 45000);

it('this computer types again without a press once the guest may only look', async () => {
  const { guest, grant, heard, say, here, typed } = await sharedAgent({ control: true });
  await say({ t: 'take' });
  await vi.waitFor(
    () => expect(heard).toContainEqual({ t: 'control', person: guest.id, you: true }),
    soon,
  );
  grant('view');
  await vi.waitFor(async () => {
    await here('back again');
    expect(typed()).toContain('back again');
  }, soon);
  const before = typed();
  await say({ t: 'input', data: 'still me' }).catch(() => {});
  await here(' and here');
  await vi.waitFor(() => expect(typed()).toBe(`${before} and here`), soon);
}, 45000);

it('an older app, which knows nothing of control, still types and hears nothing new', async () => {
  const { guest, heard, say, here, typed, told } = await sharedAgent({});
  await say({ t: 'take' });
  await vi.waitFor(
    () => expect(heard).toContainEqual({ t: 'control', person: guest.id, you: true }),
    soon,
  );
  await here('from an older app');
  await vi.waitFor(() => expect(typed()).toContain('from an older app'), soon);
  await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ t: 'control', you: false }), soon);
  expect(told()).toEqual([]);
}, 45000);

it('keeps the View guest receiving shared output after refusing a keystroke', async () => {
  const { e, heard, say, ended, typed } = await sharedAgent({}, 'view');
  const output = async (data: string) => {
    for (const channel of e.fake.channels) e.fake.send(channel, Buffer.from(data));
    await vi.waitFor(() => expect(heard).toContainEqual({ t: 'output', data }), soon);
  };
  await output('First fixture line');
  await say({ t: 'input', data: 'keystroke from a viewer' });
  await vi.waitFor(() => expect(heard).toContainEqual({ t: 'refused', error: 'no_access' }), soon);
  await output('Second fixture line');
  expect(typed()).not.toContain('keystroke from a viewer');
  expect(ended).not.toHaveBeenCalled();
}, 45000);
