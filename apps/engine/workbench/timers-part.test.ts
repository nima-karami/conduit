import type { Job } from '@conduit/workspace/contracts/scheduler';
import { expect, it, vi } from 'vitest';
import { localReach } from './reach';
import { createTimersPart, timerResources } from './timers-part';

const reach = localReach(() => []);
const setter = { person: 'guest', device: 'phone' };
const job: Job = {
  id: 'job',
  sessionId: 'a',
  origin: 'user',
  setter,
  trigger: { kind: 'in', delayMs: 60000 },
  action: { kind: 'send', message: 'private message' },
  nextAt: 60000,
  state: 'armed',
  attempts: 0,
  maxAttempts: 1,
  createdAt: 0,
  history: [],
};
const edit = {
  type: 'timer:set',
  schedule: {
    id: job.id,
    sessionId: 'b',
    message: 'Continue',
    trigger: job.trigger,
  },
};
function setup(
  control: boolean,
  owner = false,
  emit = vi.fn(),
  later = (make: () => unknown): void => emit(make()),
) {
  const run = vi.fn(async () => ({}));
  const editTimer = vi.fn(async () => {});
  const part = createTimersPart({
    who: { ...setter, via: 'client' },
    access: {
      decide: (_, action, target) =>
        (owner && target.kind === 'machine') ||
        (target.kind === 'session' && target.session === 'a' && (action === 'view' || control))
          ? { ok: true, files: 'filtered' }
          : { ok: false, error: 'no_access' },
    },
    machine: () => 'machine',
    timerState: () => ({
      type: 'timer:state',
      schedules: [
        {
          id: job.id,
          sessionId: 'a',
          message: job.action.message,
          kind: 'once',
          state: 'armed',
          origin: 'manual',
          createdAt: 0,
          nextAt: 60000,
          firedCount: 0,
          maxRepeats: 1,
        },
      ],
      jobs: [job],
      offer: { id: 'o', sessionId: 'a', line: 'limit', resetAt: 1, at: 0 } as never,
    }),
    timerSession: () => 'a',
    setterName: () => 'Guest',
    later,
    emit,
    editTimer,
    run: run as never,
  });
  return { part, emit, editTimer, run };
}
it('checks both sessions when moving a timer and refuses forged provenance', async () => {
  expect(timerResources(edit, () => 'a')).toEqual(['a', 'b']);
  expect(timerResources({ ...edit, schedule: { ...edit.schedule, setter } }, () => 'a')).toBeNull();
  const { part, editTimer } = setup(true);
  await expect(part.part.post(edit, reach)).rejects.toThrow();
  expect(editTimer).not.toHaveBeenCalled();
  await part.part.post({ ...edit, schedule: { ...edit.schedule, sessionId: 'a' } }, reach);
  expect(editTimer).toHaveBeenCalledWith(expect.anything(), setter);
});
it('shows View the due time and gives Control the message and name without device identity', () => {
  for (const control of [false, true]) {
    const { part, emit } = setup(control);
    part.changed();
    const state = emit.mock.calls[0][0];
    expect(state.schedules[0]).toMatchObject({
      nextAt: 60000,
      message: control ? 'private message' : '',
    });
    expect(state.schedules[0].setterName).toBe(control ? 'Guest' : undefined);
    expect(state.jobs[0].setter).toBeUndefined();
    expect(state.jobs[0].action.message).toBe(control ? 'private message' : '');
  }
});
it('lets only the owner arm a resume, and shows the offer to nobody else', async () => {
  const asked = [
    [
      { type: 'timer:setSessionAutoResume', sessionId: 'a', mode: 'on' },
      'scheduler.setSessionAutoResume',
    ],
    [{ type: 'timer:offer', sessionId: 'a', action: 'arm' }, 'timers.offer'],
  ] as const;
  const owner = setup(true, true);
  const guest = setup(true);
  for (const [message, method] of asked) {
    const { type: _type, ...params } = message;
    await owner.part.part.post(message, reach);
    expect(owner.run).toHaveBeenLastCalledWith(method, params);
    await expect(async () => guest.part.part.post(message, reach)).rejects.toThrow('access-ended');
  }
  expect(guest.run).not.toHaveBeenCalled();
  owner.part.changed();
  guest.part.changed();
  expect(owner.emit.mock.calls[0][0].offer).not.toBeNull();
  expect(guest.emit.mock.calls[0][0].offer).toBeNull();
});
it('has one list waiting to leave, however often the timers change', () => {
  const waiting: (() => unknown)[] = [];
  const { part } = setup(true, false, vi.fn(), (make) => void waiting.push(make));
  part.changed();
  part.changed();
  expect(waiting).toHaveLength(1);
  expect(waiting[0]()).toMatchObject({ type: 'timer:state' });
  part.changed();
  expect(waiting).toHaveLength(2);
});
