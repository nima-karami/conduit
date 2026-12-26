import { expect, it, onTestFinished, vi } from 'vitest';
import { agentOf, runsOf, soon, startEngine, workbench } from './network-engine';

it.each([false, true])(
  'preserves owner and guest timers through Cloud loss (restart: %s)',
  async (restart) => {
    const realNow = Date.now;
    let elapsed = 0;
    const time = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed);
    onTestFinished(() => time.mockRestore());
    const engine = await startEngine({ listen: true });
    const { machine, client } = await engine.join();
    const guest = engine.cloud.person('Sam');
    const { network } = engine.owner;
    const ownerAgent = await agentOf(engine);
    const sharedAgent = await agentOf(engine);
    engine.cloud.addMember(network, guest.id);
    engine.cloud.setGrants([
      {
        network,
        by: engine.owner.id,
        to: guest.id,
        agentsToo: false,
        level: 'control',
        on: { kind: 'session', machine, session: sharedAgent.session },
      },
    ]);
    const own = await workbench(engine.cloud.connect(client), machine);
    const invited = await engine.signIn(guest.id);
    const shared = await workbench(engine.cloud.connect(invited.client), machine);
    const messages = ['owner once', 'owner repeats', 'guest once', 'guest repeats'];
    const timer = (sessionId: string, message: string, repeating: boolean) => ({
      type: 'timer:set',
      schedule: {
        sessionId,
        message,
        trigger: repeating
          ? { kind: 'every', everyMs: 90_000, maxRepeats: 2 }
          : { kind: 'in', delayMs: 90_000 },
      },
    });
    await own.post(timer(ownerAgent.session, messages[0], false));
    await own.post(timer(ownerAgent.session, messages[1], true));
    await vi.waitFor(async () => {
      // Retry until the access snapshot includes the guest's grant.
      const missing = messages.slice(2).filter(
        (message) =>
          !engine
            .services()
            .core.snapshot()
            .timers.schedules.some((row) => row.message === message),
      );
      for (const message of missing)
        await shared.post(timer(sharedAgent.session, message, message.endsWith('repeats')));
      expect(engine.services().core.snapshot().timers.schedules).toHaveLength(4);
    }, soon);
    const schedules = () => engine.services().core.snapshot().timers.schedules;
    const textCount = (message: string) =>
      engine.fake.frames
        .map((frame) => Buffer.from(frame.payload).toString())
        .join('')
        .split(message).length - 1;
    const delivered = (message: string) =>
      expect.objectContaining({
        message,
        state: message.endsWith('repeats') ? 'armed' : 'done',
        lastFire: expect.objectContaining({ delivered: true }),
      });
    engine.cloud.fail('POST heartbeat', 'cloud_unreachable');
    engine.cloud.goOffline(machine);
    elapsed = 65_000;
    try {
      if (restart) await engine.restart();
      else await vi.waitFor(() => expect(shared.closed).toHaveBeenCalled(), soon);
      await engine.call('timers.test', { op: 'advance', ms: 30_000 });
      await vi.waitFor(() => {
        for (const message of restart ? messages : messages.slice(2)) {
          expect(schedules()).toContainEqual(
            expect.objectContaining({ message, state: 'waiting' }),
          );
          expect(textCount(message)).toBe(0);
        }
        // Without a restart the last verified owner devices can still send locally.
        if (!restart)
          for (const message of messages.slice(0, 2)) {
            expect(schedules()).toContainEqual(delivered(message));
            expect(textCount(message)).toBe(1);
          }
      }, soon);
      const alreadyRunning = runsOf(engine);
      engine.cloud.fail('POST heartbeat', null);
      engine.cloud.goOnline(machine);
      await vi.waitFor(
        () => {
          expect(schedules()).toEqual(expect.arrayContaining(messages.map(delivered)));
          expect(messages.map(textCount)).toEqual([1, 1, 1, 1]);
        },
        { timeout: 25_000, interval: 50 },
      );
      expect(runsOf(engine)).toBe(alreadyRunning);
      await engine.call('timers.test', { op: 'advance', ms: 0 });
      await engine.call('timers.test', { op: 'advance', ms: 0 });
      expect(messages.map(textCount)).toEqual([1, 1, 1, 1]);
    } finally {
      elapsed = 0;
    }
  },
  75_000,
);
