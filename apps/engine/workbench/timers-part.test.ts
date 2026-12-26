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
function setup(control: boolean) {
  const emit = vi.fn();
  const editTimer = vi.fn(async () => {});
  const part = createTimersPart({
    who: { ...setter, via: 'client' },
    access: {
      decide: (_, action, target) =>
        target.kind === 'session' && target.session === 'a' && (action === 'view' || control)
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
      offer: null,
    }),
    timerSession: () => 'a',
    setterName: () => 'Guest',
    later: (make) => emit(make()),
    emit,
    editTimer,
  });
  return { part, emit, editTimer };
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
