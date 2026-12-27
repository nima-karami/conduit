import { describe, expect, it } from 'vitest';
import type {
  DeliveryResult,
  Job,
  JobState,
  PreFireVerdict,
} from '../../../packages/workspace/contracts/scheduler';
import { JOB_HISTORY_MAX } from '../../../packages/workspace/contracts/scheduler';
import {
  MAX_MESSAGE_CHARS,
  MESSAGE_TOO_LONG,
} from '../../../packages/workspace/messages/message-text';
import {
  CATCHUP_MS,
  PTY_SETTLE_MS,
  type TimedMessageInput,
} from '../../../packages/workspace/messages/timed-messages';
import { type FiredEvent, Scheduler, type SchedulerDeps, toTimedMessage } from './scheduler';
import { parseSchedulerFile, serializeSchedulerFile } from './scheduler-store';

const LIMIT_MESSAGE = 'Continue';
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 7, 28, 15, 0, 0);
const VERIFY_MS = 120_000;
const RESET_MARGIN = 60_000;

/** Let the scheduler's async delivery settle. Only the SCHEDULER's timer is faked. */
const flush = () => new Promise((r) => setTimeout(r, 0));

const OK: DeliveryResult = { ok: true, joined: false };

function timeJob(over: Partial<Job> = {}): Job {
  return {
    id: 'a',
    sessionId: 's1',
    origin: 'user',
    trigger: { kind: 'in', delayMs: HOUR },
    action: { kind: 'send', message: 'Continue' },
    nextAt: NOW + HOUR,
    state: 'armed',
    attempts: 0,
    maxAttempts: 3,
    createdAt: NOW,
    history: [],
    firedCount: 0,
    ...over,
  };
}

function harness(over: Partial<SchedulerDeps> = {}) {
  let clock = NOW;
  let pending: { at: number; fn: () => void } | null = null;
  const alive = new Set<string>(['s1']);
  const known = new Set<string>(['s1', 's2']);
  const delivered: { sessionId: string; message: string }[] = [];
  const fired: FiredEvent[] = [];
  const failed: { id: string; reason: string }[] = [];
  const preFired: Job[] = [];
  let changes = 0;
  let deliverResult: DeliveryResult = OK;
  let verdict: PreFireVerdict = { go: true };

  const deps: SchedulerDeps = {
    now: () => clock,
    setTimer: (ms, fn) => {
      pending = { at: clock + ms, fn };
      return pending;
    },
    clearTimer: () => {
      pending = null;
    },
    isAlive: (id) => alive.has(id),
    sessionExists: (id) => known.has(id),
    preFire: (job) => {
      preFired.push(job);
      return verdict;
    },
    deliver: async (job) => {
      delivered.push({ sessionId: job.sessionId, message: job.action.message });
      return deliverResult;
    },
    saveNow: () => {},
    onChange: () => {
      changes += 1;
    },
    onFired: (ev) => {
      fired.push(ev);
    },
    onJobFailed: (job, reason) => {
      failed.push({ id: job.id, reason });
    },
    verifyMs: () => VERIFY_MS,
    minDelayMs: 0,
    minIntervalMs: 0,
    ...over,
  };

  const scheduler = new Scheduler(deps);

  return {
    scheduler,
    delivered,
    fired,
    failed,
    preFired,
    alive,
    known,
    changes: () => changes,
    nextWaitMs: () => (pending === null ? null : pending.at - clock),
    /** Advance the wall clock and run the armed timer if it is now due. */
    async tick(ms: number) {
      clock += ms;
      if (pending && pending.at <= clock) {
        const due = pending;
        pending = null;
        due.fn();
      }
      await flush();
    },
    setDeliverResult(r: DeliveryResult) {
      deliverResult = r;
    },
    setVerdict(v: PreFireVerdict) {
      verdict = v;
    },
    now: () => clock,
  };
}

type Harness = ReturnType<typeof harness>;

const arm = (h: Harness, over: Partial<TimedMessageInput> = {}) =>
  h.scheduler.set({
    sessionId: 's1',
    message: 'Continue',
    trigger: { kind: 'in', delayMs: 60_000 },
    ...over,
  });

const resume = (h: Harness, over: Partial<Parameters<Scheduler['armResume']>[0]> = {}) =>
  h.scheduler.armResume({
    sessionId: 's1',
    episodeId: 'e1',
    resetAt: NOW + HOUR,
    marginMs: RESET_MARGIN,
    message: LIMIT_MESSAGE,
    maxAttempts: 3,
    proposed: false,
    ...over,
  });

describe('arming', () => {
  it('does not rearm due jobs while their delivery is in flight', async () => {
    let release!: (value: DeliveryResult) => void;
    const pending = new Promise<DeliveryResult>((resolve) => {
      release = resolve;
    });
    const h = harness({ deliver: () => pending });
    arm(h);
    await h.tick(60_000);
    expect(h.nextWaitMs()).toBe(null);
    release(OK);
    await h.tick(0);
    expect(h.fired).toHaveLength(1);
    expect(h.scheduler.list()[0].state).toBe('done');
  });

  it('accepts a job, derives nextAt from the trigger and arms the earliest timer', () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok).toBe(true);
    expect(h.scheduler.list()).toHaveLength(1);
    expect(h.scheduler.list()[0].nextAt).toBe(NOW + 60_000);
    expect(h.nextWaitMs()).toBe(60_000);
    expect(h.changes()).toBe(1);
  });

  it('arms to the EARLIEST nextAt across jobs, not the newest', () => {
    const h = harness();
    arm(h, { trigger: { kind: 'in', delayMs: 10 * 60_000 } });
    arm(h, { trigger: { kind: 'in', delayMs: 2 * 60_000 } });
    expect(h.nextWaitMs()).toBe(2 * 60_000);
  });

  it('refuses a job for a session the manager does not know', () => {
    const h = harness();
    expect(arm(h, { sessionId: 'ghost' })).toEqual({
      ok: false,
      error: 'That session is gone.',
    });
    expect(h.scheduler.list()).toHaveLength(0);
  });

  it('refuses a fourth job on one session', () => {
    const h = harness();
    for (let i = 0; i < 3; i++) expect(arm(h).ok).toBe(true);
    const r = arm(h);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/already on this session/);
  });

  it('replaces by id when the composer saves an edit, keeping one row', () => {
    const h = harness();
    const first = arm(h);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const again = h.scheduler.set({
      id: first.job.id,
      sessionId: 's1',
      message: 'Do this again',
      trigger: { kind: 'in', delayMs: 5 * 60_000 },
    });
    expect(again.ok).toBe(true);
    expect(h.scheduler.list()).toHaveLength(1);
    expect(h.scheduler.list()[0].action.message).toBe('Do this again');
    expect(h.scheduler.list()[0].firedCount).toBe(0);
  });

  it('arms no timer at all when nothing is scheduled', () => {
    const h = harness();
    h.scheduler.evaluate();
    expect(h.nextWaitMs()).toBeNull();
  });

  it('set rejects a 16001-char message with MESSAGE_TOO_LONG', () => {
    const h = harness();
    expect(arm(h, { message: 'x'.repeat(MAX_MESSAGE_CHARS + 1) })).toEqual({
      ok: false,
      error: MESSAGE_TOO_LONG,
    });
    expect(h.scheduler.list()).toHaveLength(0);
  });

  it('keeps line breaks in time-job messages', () => {
    const h = harness();
    const r = arm(h, { message: 'first line\r\nsecond line' });
    expect(r.ok && r.job.action.message).toBe('first line\nsecond line');
  });
});

describe('firing into a live PTY', () => {
  it('delivers the message once and marks a once job done', async () => {
    const h = harness();
    arm(h);
    await h.tick(60_000);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: 'Continue' }]);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'done', firedCount: 1 });
    expect(h.fired).toHaveLength(1);
    expect(h.fired[0]).toMatchObject({ sessionId: 's1', delivered: true, late: false });
  });

  it('drops the timer once nothing is armed', async () => {
    const h = harness();
    arm(h);
    await h.tick(60_000);
    expect(h.nextWaitMs()).toBeNull();
  });

  it('re-arms an interval until its repeat count and then stops', async () => {
    const h = harness();
    expect(
      h.scheduler.set({
        sessionId: 's1',
        message: 'again',
        trigger: { kind: 'every', everyMs: 1000, maxRepeats: 3 },
      }).ok,
    ).toBe(true);
    for (let i = 0; i < 4; i++) await h.tick(1000);
    expect(h.delivered).toHaveLength(3);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'done', firedCount: 3 });
    expect(h.nextWaitMs()).toBeNull();
  });

  it('collapses several elapsed interval slots into ONE delivery', async () => {
    const h = harness();
    h.scheduler.set({
      sessionId: 's1',
      message: 'again',
      trigger: { kind: 'every', everyMs: HOUR, maxRepeats: 10 },
    });
    // Four slots elapse while the process is busy elsewhere; the timer fires once, late.
    await h.tick(4 * HOUR);
    expect(h.delivered).toHaveLength(1);
    expect(h.scheduler.list()[0].firedCount).toBe(4);
    expect(h.scheduler.list()[0].nextAt).toBeGreaterThan(h.now());
  });

  it('reports delivered:false when the process dies between the text and the Enter', async () => {
    const h = harness();
    arm(h);
    h.setDeliverResult({ ok: false, reason: 'write failed' });
    await h.tick(60_000);
    expect(h.fired[0]).toMatchObject({ delivered: false, reason: 'noSession' });
    // The slot is consumed: half the message is already in the PTY (plan assumption 6).
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'done', firedCount: 1 });
    expect(h.scheduler.list()[0].history.map((e) => e.reason)).toContain('write failed');
  });

  it('a delivery that throws keeps the error text in history and consumes the slot', async () => {
    const h = harness({
      deliver: async () => {
        throw new Error('pty write threw');
      },
    });
    arm(h);
    await h.tick(60_000);
    const job = h.scheduler.list()[0];
    expect(job.state).toBe('done');
    expect(job.history.map((e) => e.reason)).toContain('pty write threw');
  });

  it('refuses an edit while that job is being delivered', async () => {
    let release: (v: DeliveryResult) => void = () => {};
    const h = harness({
      deliver: () =>
        new Promise<DeliveryResult>((r) => {
          release = r;
        }),
    });
    const first = arm(h);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await h.tick(60_000);
    expect(arm(h, { id: first.job.id, message: 'edited' })).toMatchObject({ ok: false });
    release(OK);
    await h.tick(0);
    expect(h.scheduler.list()[0].action.message).toBe('Continue');
  });

  it('refuses an interval whose last repeat would fall past the epoch ceiling', () => {
    const h = harness();
    expect(
      arm(h, { trigger: { kind: 'every', everyMs: 365 * 24 * HOUR, maxRepeats: 100 } }),
    ).toEqual({ ok: false, error: 'That time could not be read — use HH:MM.' });
  });

  it('a late fire into a gone session projects lastFire late', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    expect(h.scheduler.list()[0].state).toBe('waiting');
    h.alive.add('s1');
    h.setDeliverResult({ ok: false, reason: 'gone' });
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(toTimedMessage(h.scheduler.list()[0])?.lastFire).toMatchObject({
      late: true,
      delivered: false,
      reason: 'noSession',
    });
  });

  it('an edit starts a new history: the old last fire does not show on the new schedule', async () => {
    const h = harness();
    const first = arm(h, { trigger: { kind: 'every', everyMs: HOUR, maxRepeats: 3 } });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await h.tick(HOUR);
    expect(toTimedMessage(h.scheduler.list()[0])?.lastFire).toBeDefined();
    const edited = arm(h, { id: first.job.id, trigger: { kind: 'in', delayMs: HOUR } });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(toTimedMessage(edited.job)?.lastFire).toBeUndefined();
  });

  it('stores only validated trigger fields from the IPC input', () => {
    const h = harness();
    const r = arm(h, {
      trigger: {
        kind: 'in',
        delayMs: 60_000,
        extra: 'x',
      } as unknown as TimedMessageInput['trigger'],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.job.trigger).toEqual({ kind: 'in', delayMs: 60_000 });
    expect(
      arm(h, { trigger: { kind: 'at', clock: 5 } as unknown as TimedMessageInput['trigger'] }),
    ).toEqual({ ok: false, error: 'Unknown trigger.' });
    expect(arm(h, { trigger: { kind: 'every', everyMs: 2 ** 52, maxRepeats: 2 } })).toEqual({
      ok: false,
      error: 'Unknown trigger.',
    });
  });

  it('send now refuses a cancelled job', async () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    h.scheduler.cancel(r.job.id, 'human');
    await expect(h.scheduler.sendNow(r.job.id)).resolves.toBe(false);
    expect(h.delivered).toHaveLength(0);
  });

  it('never touches a job twice while its delivery is in flight', async () => {
    let release: (v: DeliveryResult) => void = () => {};
    const h = harness({
      deliver: () => new Promise<DeliveryResult>((r) => (release = r)),
    });
    arm(h);
    await h.tick(60_000);
    h.scheduler.evaluate();
    h.scheduler.evaluate();
    release(OK);
    await flush();
    expect(h.fired).toHaveLength(1);
  });

  it('records a joined delivery in the job history', async () => {
    const h = harness();
    arm(h);
    h.setDeliverResult({ ok: true, joined: true });
    await h.tick(60_000);
    expect(h.scheduler.list()[0].history.map((e) => e.reason)).toContain(
      'lines joined (no bracketed paste)',
    );
  });

  it('overdue fires once flagged late', async () => {
    const h = harness();
    arm(h);
    h.scheduler.advanceClock(10 * 60_000);
    await flush();
    expect(h.delivered).toHaveLength(1);
    expect(h.fired[0]).toMatchObject({ late: true, delivered: true });
  });

  it('history capped at 20', async () => {
    const h = harness();
    h.scheduler.set({
      sessionId: 's1',
      message: 'again',
      trigger: { kind: 'every', everyMs: 1000, maxRepeats: 25 },
    });
    for (let i = 0; i < 25; i++) {
      h.scheduler.advanceClock(1000);
      await flush();
    }
    expect(h.scheduler.list()[0].state).toBe('done');
    expect(h.scheduler.list()[0].history).toHaveLength(JOB_HISTORY_MAX);
  });
});

describe('waiting for a PTY', () => {
  it('goes waiting instead of writing when the session is not live, and holds nextAt', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.list()[0]).toMatchObject({
      state: 'waiting',
      waitingSince: NOW + 60_000,
      nextAt: NOW + 60_000,
    });
    expect(h.fired).toHaveLength(0);
  });

  it('raises no further change once it is already waiting', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    const after = h.changes();
    h.scheduler.evaluate();
    h.scheduler.evaluate();
    expect(h.changes()).toBe(after);
  });

  it('arms no clock for a waiting job — it wakes on term:start', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    expect(h.nextWaitMs()).toBeNull();
  });

  it('delivers once, late, PTY_SETTLE_MS after that session starts', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);

    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    expect(h.nextWaitMs()).toBe(PTY_SETTLE_MS);

    // A message written into a shell that has not printed its prompt is lost, so nothing goes
    // out before the settle window closes.
    await h.tick(PTY_SETTLE_MS - 1);
    expect(h.delivered).toHaveLength(0);

    await h.tick(1);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: 'Continue' }]);
    expect(h.fired[0]).toMatchObject({ late: true, delivered: true });
    expect(h.scheduler.list()[0].state).toBe('done');
  });

  it('delivers a waiting job EXACTLY once even if term:start repeats', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    await h.tick(PTY_SETTLE_MS);
    expect(h.delivered).toHaveLength(1);
  });

  it('skips a manual job that became deliverable past its 6 hour window', async () => {
    const h = harness();
    arm(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    await h.tick(6 * HOUR + 1);
    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(h.delivered).toHaveLength(0);
    expect(h.fired[0]).toMatchObject({ delivered: false, reason: 'expired' });
    expect(h.scheduler.list()[0].state).toBe('done');
  });

  it('still delivers a limit job ten hours late — the lid-closed-overnight case', async () => {
    const h = harness();
    resume(h, { resetAt: NOW + 60_000 });
    h.alive.delete('s1');
    await h.tick(2 * 60_000);
    await h.tick(10 * HOUR);
    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
    expect(h.scheduler.list()[0].state).toBe('verifying');
    expect(h.scheduler.list()[0].history.map((e) => e.reason)).toContain('late');
  });

  it('waiting until PTY start, preFire runs again', async () => {
    const h = harness();
    resume(h, { resetAt: NOW + 60_000 });
    h.alive.delete('s1');
    await h.tick(2 * 60_000);
    expect(h.scheduler.list()[0].state).toBe('waiting');
    expect(h.preFired).toHaveLength(0);

    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(h.preFired).toHaveLength(1);
    expect(h.delivered).toHaveLength(1);
  });
});

describe('the limit job', () => {
  it('arms Continue one minute past the reset', () => {
    const h = harness();
    const r = resume(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.job).toMatchObject({
      origin: 'limit',
      action: { kind: 'send', message: LIMIT_MESSAGE },
      trigger: {
        kind: 'limit-reset',
        episodeId: 'e1',
        resetAt: NOW + HOUR,
        marginMs: RESET_MARGIN,
      },
    });
    expect(r.job.nextAt).toBe(NOW + HOUR + RESET_MARGIN);
  });

  it('second armResume updates the one live job', () => {
    const h = harness();
    resume(h, { episodeId: 'e1', resetAt: NOW + HOUR });
    resume(h, { episodeId: 'e2', resetAt: NOW + 2 * HOUR });
    const r = resume(h, { episodeId: 'e3', resetAt: NOW + 3 * HOUR });
    const limits = h.scheduler.list().filter((j) => j.trigger.kind === 'limit-reset');
    expect(limits).toHaveLength(1);
    expect(limits[0].nextAt).toBe(NOW + 3 * HOUR + RESET_MARGIN);
    expect(r.ok && r.job.id).toBe(limits[0].id);
  });

  it('limit-reset job ignores caps', () => {
    const h = harness();
    for (let i = 0; i < 3; i++) expect(arm(h).ok).toBe(true);
    expect(arm(h).ok).toBe(false);
    expect(resume(h).ok).toBe(true);
    expect(h.scheduler.list()).toHaveLength(4);
  });

  it('caps count only time jobs, not limit-reset jobs', () => {
    const h = harness();
    resume(h);
    for (let i = 0; i < 3; i++) expect(arm(h).ok).toBe(true);
    expect(h.scheduler.list()).toHaveLength(4);
  });

  it('leaves manual jobs on the same session alone', () => {
    const h = harness();
    arm(h);
    resume(h);
    expect(h.scheduler.list()).toHaveLength(2);
  });

  it('arms a reset that has already passed for immediate delivery, not the past', async () => {
    const h = harness();
    const r = resume(h, { resetAt: NOW - HOUR });
    expect(r.ok && r.job.nextAt).toBe(NOW);
    await h.tick(0);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
  });

  it('proposed never fires; accept arms', async () => {
    const h = harness();
    const r = resume(h, { proposed: true });
    await h.tick(HOUR + RESET_MARGIN);
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.list()[0].state).toBe('proposed');

    expect(h.scheduler.accept(r.ok ? r.job.id : '')).toBe(true);
    await h.tick(0);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
    expect(h.scheduler.list()[0].state).toBe('verifying');
  });

  it('accept refuses a job that is not proposed', () => {
    const h = harness();
    const r = resume(h);
    expect(h.scheduler.accept(r.ok ? r.job.id : '')).toBe(false);
  });

  it('skips with preFire reason, writes nothing', async () => {
    const h = harness();
    h.setVerdict({ go: false, reason: 'a turn is running' });
    resume(h, { resetAt: NOW + 60_000 });
    await h.tick(2 * 60_000);
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'skipped' });
    expect(h.scheduler.list()[0].history.at(-1)?.reason).toBe('a turn is running');
    expect(h.failed).toHaveLength(0);
  });

  it('verifying → done on resumed', async () => {
    const h = harness();
    resume(h);
    await h.tick(HOUR + RESET_MARGIN);
    expect(h.scheduler.list()[0].state).toBe('verifying');
    h.scheduler.resolveVerify('s1', { kind: 'resumed' });
    expect(h.scheduler.list()[0].state).toBe('done');
    expect(h.failed).toHaveLength(0);
  });

  it('re-arms on limited until maxAttempts then failed still limited', async () => {
    const h = harness();
    resume(h, { maxAttempts: 2 });
    await h.tick(HOUR + RESET_MARGIN);
    expect(h.delivered).toHaveLength(1);

    h.scheduler.resolveVerify('s1', { kind: 'limited', resetAt: NOW + 2 * HOUR });
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'armed', attempts: 1 });
    expect(h.scheduler.list()[0].nextAt).toBe(NOW + 2 * HOUR + RESET_MARGIN);

    await h.tick(HOUR);
    expect(h.delivered).toHaveLength(2);

    h.scheduler.resolveVerify('s1', { kind: 'limited', resetAt: NOW + 3 * HOUR });
    expect(h.scheduler.list()[0].state).toBe('failed');
    expect(h.failed).toEqual([{ id: h.scheduler.list()[0].id, reason: 'still limited' }]);
  });

  it('verify timeout → failed no response', async () => {
    const h = harness();
    resume(h);
    await h.tick(HOUR + RESET_MARGIN);
    expect(h.scheduler.list()[0].state).toBe('verifying');
    await h.tick(VERIFY_MS);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'failed' });
    expect(h.failed).toEqual([{ id: h.scheduler.list()[0].id, reason: 'no response' }]);
  });

  it('a failed delivery goes failed and raises onJobFailed', async () => {
    const h = harness();
    h.setDeliverResult({ ok: false, reason: 'write failed' });
    resume(h, { resetAt: NOW + 60_000 });
    await h.tick(2 * 60_000);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'failed' });
    expect(h.failed).toEqual([{ id: h.scheduler.list()[0].id, reason: 'write failed' }]);
  });

  it('expires a limit job older than resetAt + 24 h', () => {
    const h = harness();
    const r = resume(h, { resetAt: NOW + HOUR, proposed: true });
    h.scheduler.advanceClock(26 * HOUR);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'cancelled' });
    expect(h.scheduler.list()[0].history.at(-1)?.reason).toBe('expired');
    expect(r.ok).toBe(true);
  });

  it('cancelSession cancels every live job of the session with its reason', () => {
    const h = harness();
    arm(h);
    resume(h, { proposed: true });
    h.scheduler.cancelSession('s1', 'agent exited');
    expect(h.scheduler.list().map((j) => j.state)).toEqual(['cancelled', 'cancelled']);
    expect(h.scheduler.list()[0].history.at(-1)?.reason).toBe('agent exited');
  });
});

describe('cancel, renew, send now', () => {
  it('cancel marks the job cancelled and keeps the record', () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok && h.scheduler.cancel(r.job.id, 'by user')).toBe(true);
    expect(h.scheduler.list()).toHaveLength(1);
    expect(h.scheduler.list()[0].state).toBe('cancelled');
    expect(h.nextWaitMs()).toBeNull();
  });

  it('cancel of an unknown id is a harmless false', () => {
    const h = harness();
    expect(h.scheduler.cancel('nope', 'by user')).toBe(false);
  });

  it('renew resets firedCount and recomputes nextAt from now', async () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await h.tick(60_000);
    expect(h.scheduler.list()[0].state).toBe('done');
    const renewed = h.scheduler.renewSchedule(r.job.id);
    expect(renewed.ok).toBe(true);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'armed', firedCount: 0 });
    expect(h.scheduler.list()[0].nextAt).toBe(h.now() + 60_000);
  });

  it('renew refuses a cancelled job', () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    h.scheduler.cancel(r.job.id, 'by user');
    expect(h.scheduler.renewSchedule(r.job.id)).toEqual({
      ok: false,
      error: 'That timed message is gone.',
    });
  });

  it('send now delivers immediately and moves neither firedCount nor nextAt', async () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(await h.scheduler.sendNow(r.job.id)).toBe(true);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: 'Continue' }]);
    expect(h.scheduler.list()[0]).toMatchObject({ firedCount: 0, nextAt: NOW + 60_000 });
    expect(h.fired).toHaveLength(0);
  });

  it('sends an armed auto-resume now through the normal verification path only once', async () => {
    const h = harness();
    const r = resume(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const first = h.scheduler.sendNow(r.job.id);
    await expect(h.scheduler.sendNow(r.job.id)).resolves.toBe(false);
    await expect(first).resolves.toBe(true);
    await flush();

    expect(h.preFired).toHaveLength(1);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
    expect(h.scheduler.list()[0].state).toBe('verifying');
  });

  it('send now answers false for a session with no live PTY', async () => {
    const h = harness();
    const r = arm(h);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    h.alive.delete('s1');
    expect(await h.scheduler.sendNow(r.job.id)).toBe(false);
    expect(h.delivered).toHaveLength(0);
  });

  it('send once delivers without creating a job and keeps line breaks', async () => {
    const h = harness();
    expect(await h.scheduler.sendOnce('s1', 'ping\r\nnow')).toBe(true);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: 'ping\nnow' }]);
    expect(h.scheduler.list()).toHaveLength(0);
  });

  it('send once refuses an empty message rather than pressing a bare Enter', async () => {
    const h = harness();
    expect(await h.scheduler.sendOnce('s1', '   ')).toBe(false);
    expect(h.delivered).toHaveLength(0);
  });
});

describe('lifecycle', () => {
  it('drops a disposed session jobs and re-arms', () => {
    const h = harness();
    arm(h);
    h.scheduler.set({ sessionId: 's2', message: 'other', trigger: { kind: 'in', delayMs: HOUR } });
    h.scheduler.onSessionDisposed('s1');
    const live = h.scheduler.list().filter((j) => j.state !== 'cancelled');
    expect(live.map((j) => j.sessionId)).toEqual(['s2']);
    expect(
      h.scheduler
        .list()
        .find((j) => j.sessionId === 's1')
        ?.history.at(-1)?.reason,
    ).toBe('session closed');
    expect(h.nextWaitMs()).toBe(HOUR);
  });

  it('history lists a session jobs including terminal ones, newest first', () => {
    const h = harness();
    arm(h);
    const second = arm(h);
    if (second.ok) h.scheduler.cancel(second.job.id, 'by user');
    const ids = h.scheduler.history('s1').map((j) => j.state);
    expect(ids).toEqual(['cancelled', 'armed']);
    expect(h.scheduler.history('s2')).toEqual([]);
  });

  it('load drops jobs whose session is gone, and never re-persists them', () => {
    const h = harness();
    h.scheduler.load([timeJob({ id: 'a' }), timeJob({ id: 'b', sessionId: 'gone' })]);
    expect(h.scheduler.list().map((j) => j.id)).toEqual(['a']);
    expect(h.changes()).toBe(0);
  });

  it('a restored job whose moment passed while the app was closed waits, silently', async () => {
    const h = harness();
    h.alive.delete('s1');
    h.scheduler.load([timeJob({ id: 'a', nextAt: NOW - 60_000, createdAt: NOW - HOUR })]);
    await flush();
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.list()[0].state).toBe('waiting');
  });

  it('stop clears the timer so no handle outlives the app', () => {
    const h = harness();
    arm(h);
    h.scheduler.stop();
    expect(h.nextWaitMs()).toBeNull();
  });

  it('advanceClock shifts the job clock and re-evaluates (the CONDUIT_E2E seam)', async () => {
    const h = harness();
    h.scheduler.set({
      sessionId: 's1',
      message: 'again',
      trigger: { kind: 'every', everyMs: 1000, maxRepeats: 3 },
    });
    for (let i = 0; i < 4; i++) {
      h.scheduler.advanceClock(1000);
      await flush();
    }
    expect(h.delivered).toHaveLength(3);
    expect(h.scheduler.list()[0].state).toBe('done');
  });

  it('a suspend past a fire delivers on resume rather than never', async () => {
    const h = harness({});
    arm(h);
    // setTimeout does not advance across a Windows suspend: the clock moved, the timer did not.
    await h.tick(0);
    h.scheduler.advanceClock(2 * HOUR);
    await flush();
    expect(h.delivered).toHaveLength(1);
    expect(h.fired[0].late).toBe(true);
  });

  it('clamps a very distant nextAt to the setTimeout ceiling and re-arms', () => {
    const h = harness();
    h.scheduler.set({
      sessionId: 's1',
      message: 'far',
      trigger: { kind: 'in', delayMs: 40 * 24 * HOUR },
    });
    expect(h.nextWaitMs()).toBe(2_147_483_647);
  });

  it('toTimedMessage projects a time job like TimerScheduler did', () => {
    const h = harness();
    const r = h.scheduler.set({
      sessionId: 's1',
      message: 'hello',
      trigger: { kind: 'every', everyMs: HOUR, maxRepeats: 4 },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(toTimedMessage(r.job)).toEqual({
      id: r.job.id,
      sessionId: 's1',
      message: 'hello',
      kind: 'interval',
      nextAt: NOW + HOUR,
      everyMs: HOUR,
      maxRepeats: 4,
      firedCount: 0,
      state: 'armed',
      origin: 'manual',
      createdAt: NOW,
    });
  });

  it('toTimedMessage projects a limit job as a limit schedule and hides proposed ones', () => {
    const h = harness();
    const live = resume(h);
    const proposed = resume(h, { episodeId: 'e2', proposed: true });
    expect(live.ok && toTimedMessage(live.job)).toMatchObject({
      kind: 'once',
      origin: 'limit',
      message: LIMIT_MESSAGE,
    });
    expect(proposed.ok && toTimedMessage(proposed.job)).toBe(null);
  });
});

/**
 * A harness whose deliver writes the text, yields, then writes the Enter — like the real one.
 * Writes are tagged with the session they landed in, so a cross-session test can read one PTY's
 * stream in isolation.
 */
function interleavingHarness() {
  let clock = NOW;
  let pending: { at: number; fn: () => void } | null = null;
  const alive = new Set<string>(['s1', 's2']);
  const entries: { sessionId: string; write: string }[] = [];
  let changes = 0;

  const scheduler = new Scheduler({
    now: () => clock,
    saveNow: () => {},
    setTimer: (ms, fn) => {
      pending = { at: clock + ms, fn };
      return pending;
    },
    clearTimer: () => {
      pending = null;
    },
    isAlive: (id) => alive.has(id),
    deliver: async (job) => {
      const { sessionId } = job;
      entries.push({ sessionId, write: job.action.message });
      // The submit gap. Anything that starts a second delivery here corrupts the first.
      await Promise.resolve();
      await Promise.resolve();
      entries.push({ sessionId, write: 'CR' });
      return OK;
    },
    sessionExists: () => true,
    preFire: () => ({ go: true }),
    onChange: () => {
      changes += 1;
    },
    onFired: () => {},
    onJobFailed: () => {},
    verifyMs: () => VERIFY_MS,
    minDelayMs: 0,
    minIntervalMs: 0,
  });

  return {
    scheduler,
    alive,
    entries,
    changes: () => changes,
    /** What ONE session's PTY received, in order. */
    writes: (sessionId = 's1') =>
      entries.filter((e) => e.sessionId === sessionId).map((e) => e.write),
    async tick(ms: number) {
      clock += ms;
      if (pending && pending.at <= clock) {
        const due = pending;
        pending = null;
        due.fn();
      }
      // Several microtask turns: enough for two chained deliveries to finish.
      for (let i = 0; i < 12; i++) await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      for (let i = 0; i < 12; i++) await Promise.resolve();
    },
  };
}

/**
 * A real delivery is TWO writes 120 ms apart (apps/desktop/main/main.ts `deliverTimedMessage`), so the
 * harness's atomic `deliver` fake cannot see the defect this covers: two jobs due at the
 * same instant on one session interleaving into `msgA msgB CR CR` — one garbled line, executed.
 *
 * The restart catch-up makes it deterministic rather than a race: every `waiting` job for a
 * session becomes deliverable at the same settle expiry.
 */
describe('one delivery at a time per session', () => {
  const armBoth = (h: ReturnType<typeof interleavingHarness>) => {
    h.scheduler.set({
      sessionId: 's1',
      message: 'first',
      trigger: { kind: 'in', delayMs: 60_000 },
    });
    h.scheduler.set({
      sessionId: 's1',
      message: 'second',
      trigger: { kind: 'in', delayMs: 60_000 },
    });
  };

  it('never interleaves two jobs that come due together', async () => {
    const h = interleavingHarness();
    armBoth(h);
    await h.tick(60_000);
    // Each message is immediately followed by ITS Enter. Interleaved, this reads
    // ['first', 'second', 'CR', 'CR'] — one line the shell would execute as "first second".
    expect(h.writes()).toEqual(['first', 'CR', 'second', 'CR']);
  });

  it('never interleaves the restart catch-up, where both become deliverable at once', async () => {
    const h = interleavingHarness();
    armBoth(h);
    h.alive.delete('s1');
    await h.tick(60_000);
    expect(h.writes()).toEqual([]);

    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(h.writes()).toEqual(['first', 'CR', 'second', 'CR']);
  });

  it('queues Send now behind a fire already in flight', async () => {
    const h = interleavingHarness();
    h.scheduler.set({
      sessionId: 's1',
      message: 'scheduled',
      trigger: { kind: 'in', delayMs: 60_000 },
    });
    const sendNow = (async () => {
      await Promise.resolve();
      return h.scheduler.sendOnce('s1', 'by hand');
    })();
    await h.tick(60_000);
    await sendNow;
    expect(h.writes()).toEqual(['scheduled', 'CR', 'by hand', 'CR']);
  });

  it('sanitizes at the fire, so a hand-edited file cannot put ESC or CR into the PTY', async () => {
    const h = interleavingHarness();
    h.scheduler.load([timeJob({ id: 'tm-x', nextAt: NOW + 1000, createdAt: NOW - 1000 })]);
    // Reach past the loader the way a corrupt file or an older build would.
    const loaded = h.scheduler.list()[0] as { action: { message: string } };
    loaded.action.message = `go${String.fromCharCode(27)}[31m${String.fromCharCode(13)}now`;
    await h.tick(1000);
    expect(h.writes()[0]).not.toContain(String.fromCharCode(27));
    expect(h.writes()[0]).not.toContain(String.fromCharCode(13));
    expect(h.writes()).toEqual(['go[31m\nnow', 'CR']);
  });
});

/**
 * Nothing serializes ACROSS sessions — `sessionQueue` and `settleUntil` are both keyed by session
 * id, and `evaluate()` walks every job in ONE synchronous pass. That is deliberate (two
 * PTYs are two independent shells), but it means one session's dead process, open settle window
 * or stalled write must never reach into another session's delivery.
 */
describe('a change while a send is under way', () => {
  function held() {
    const releases: ((result: DeliveryResult) => void)[] = [];
    const sent: string[] = [];
    const h = harness({
      deliver: (job) => {
        sent.push(job.action.message);
        return new Promise<DeliveryResult>((resolve) => releases.push(resolve));
      },
    });
    return { h, sent, releases };
  }

  it('does not send a job cancelled while it waits behind another send', async () => {
    const { h, sent, releases } = held();
    arm(h, { message: 'first' });
    const second = arm(h, { message: 'second' });
    if (!second.ok) throw new Error(second.error);
    await h.tick(60_000);
    expect(sent).toEqual(['first']);
    expect(h.scheduler.cancel(second.job.id, 'by user')).toBe(true);
    releases[0](OK);
    await h.tick(0);
    expect(sent).toEqual(['first']);
    expect(h.fired.map((e) => e.id)).not.toContain(second.job.id);
    expect(h.scheduler.list().find((j) => j.id === second.job.id)?.state).toBe('cancelled');
  });

  it('refuses to renew a job that is being sent', async () => {
    const { h, releases } = held();
    const set = arm(h);
    if (!set.ok) throw new Error(set.error);
    await h.tick(60_000);
    expect(h.scheduler.renewSchedule(set.job.id)).toMatchObject({ ok: false });
    releases[0](OK);
    await h.tick(0);
    expect(h.scheduler.renewSchedule(set.job.id)).toMatchObject({ ok: true });
    await h.tick(60_000);
    expect(releases).toHaveLength(2);
  });
});

describe('a stop while a message is being typed', () => {
  const never = new Promise<never>(() => {});

  /** Types, and leaves the scheduler as a crash would find it on disk. */
  async function crashed(trigger: TimedMessageInput['trigger']) {
    let disk = '';
    const h: Harness = harness({
      deliver: () => never,
      saveNow: () => {
        disk = serializeSchedulerFile(
          { version: 2, jobs: h.scheduler.list(), episodes: [] },
          h.now(),
        );
      },
    });
    arm(h, { trigger });
    await h.tick(60_000);
    return parseSchedulerFile(disk, { maxAttempts: 3 }).jobs;
  }

  it('is on disk before the first key, and is never typed again by itself', async () => {
    const h = harness();
    h.scheduler.load(await crashed({ kind: 'in', delayMs: 60_000 }));
    await h.tick(HOUR);
    expect(h.delivered).toEqual([]);
    expect(h.scheduler.unconfirmed()).toHaveLength(1);
    expect(h.scheduler.list().map(toTimedMessage)).toMatchObject([
      { state: 'done', firedCount: 0, lastFire: { delivered: false, reason: 'unconfirmed' } },
    ]);
    const again = serializeSchedulerFile(
      { version: 2, jobs: h.scheduler.list(), episodes: [] },
      h.now(),
    );
    expect(parseSchedulerFile(again, { maxAttempts: 3 }).jobs).toEqual(h.scheduler.list());
  });

  it('is sent once when the person asks for it', async () => {
    const h = harness();
    h.scheduler.load(await crashed({ kind: 'in', delayMs: 60_000 }));
    const [{ id }] = h.scheduler.unconfirmed();
    const both = [h.scheduler.sendNow(id), h.scheduler.sendNow(id)];
    expect(await Promise.all(both)).toEqual([true, false]);
    expect(h.delivered).toHaveLength(1);
    expect(h.scheduler.unconfirmed()).toEqual([]);
    expect(h.scheduler.list()[0].state).toBe('done');
  });

  it('stays unconfirmed when sending it again fails', async () => {
    const h = harness();
    h.scheduler.load(await crashed({ kind: 'in', delayMs: 60_000 }));
    h.alive.clear();
    expect(await h.scheduler.sendNow(h.scheduler.unconfirmed()[0].id)).toBe(false);
    expect(h.scheduler.unconfirmed()).toHaveLength(1);
  });

  it('can be let go', async () => {
    const h = harness();
    h.scheduler.load(await crashed({ kind: 'in', delayMs: 60_000 }));
    expect(h.scheduler.dismissUnconfirmed(h.scheduler.unconfirmed()[0].id)).toBe(true);
    expect(h.scheduler.unconfirmed()).toEqual([]);
    expect(h.scheduler.list().map(toTimedMessage)).toEqual([null]);
  });

  it('keeps the later repeats of an interval', async () => {
    const h = harness();
    const repeat = timeJob({
      trigger: { kind: 'every', everyMs: HOUR, maxRepeats: 3 },
      nextAt: NOW,
      state: 'sending',
    });
    h.scheduler.load([repeat]);
    await h.tick(0);
    expect(h.delivered).toEqual([]);
    expect(h.scheduler.list()[0]).toMatchObject({ state: 'armed', firedCount: 1 });
    await h.tick(HOUR);
    expect(h.delivered).toHaveLength(1);
    expect(h.scheduler.unconfirmed()).toHaveLength(1);
  });

  it('watches for a resume it may have sent instead of sending it twice', async () => {
    const h = harness();
    resume(h);
    const [job] = h.scheduler.list();
    const next = harness();
    next.scheduler.load([{ ...job, state: 'sending', nextAt: NOW }]);
    await next.tick(0);
    expect(next.delivered).toEqual([]);
    expect(next.scheduler.list()[0].state).toBe('verifying');
    await next.tick(VERIFY_MS);
    expect(next.failed).toMatchObject([{ reason: 'no response' }]);
  });

  it('waits for the send under way on a normal stop, and starts no other', async () => {
    let finish: (result: DeliveryResult) => void = () => {};
    const sent: string[] = [];
    const h = harness({
      deliver: (job) => {
        sent.push(job.action.message);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    });
    arm(h, { message: 'first' });
    arm(h, { message: 'second' });
    await h.tick(60_000);
    let settled = false;
    const stopped = h.scheduler.settleForStop(never).then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    expect(await h.scheduler.sendOnce('s2', 'third')).toBe(false);
    finish(OK);
    await stopped;
    expect(sent).toEqual(['first']);
    expect(h.scheduler.list().map((j) => j.state)).toEqual(['done', 'armed']);
  });

  it('gives up at the deadline and leaves the send unconfirmed', async () => {
    const h = harness({ deliver: () => never });
    arm(h);
    await h.tick(60_000);
    await h.scheduler.settleForStop(Promise.resolve());
    expect(h.scheduler.list()[0].state).toBe('sending');
  });
});

describe('parallel sessions', () => {
  const armFor = (h: Harness, sessionId: string, message: string) =>
    h.scheduler.set({ sessionId, message, trigger: { kind: 'in', delayMs: 60_000 } });

  it('gives each session its OWN message when both come due in one pass', async () => {
    const h = harness();
    h.alive.add('s2');
    armFor(h, 's1', 'alpha');
    armFor(h, 's2', 'bravo');
    await h.tick(60_000);

    expect(h.delivered).toHaveLength(2);
    expect(h.delivered.filter((d) => d.sessionId === 's1')).toEqual([
      { sessionId: 's1', message: 'alpha' },
    ]);
    expect(h.delivered.filter((d) => d.sessionId === 's2')).toEqual([
      { sessionId: 's2', message: 'bravo' },
    ]);
    expect(h.fired.map((f) => `${f.sessionId}:${f.delivered}`).sort()).toEqual([
      's1:true',
      's2:true',
    ]);
    expect(h.scheduler.list().every((s) => s.state === 'done' && s.firedCount === 1)).toBe(true);
  });

  it('keeps each session PTY clean: message then ITS Enter, never the other session text', async () => {
    const h = interleavingHarness();
    h.scheduler.set({
      sessionId: 's1',
      message: 'alpha',
      trigger: { kind: 'in', delayMs: 60_000 },
    });
    h.scheduler.set({
      sessionId: 's2',
      message: 'bravo',
      trigger: { kind: 'in', delayMs: 60_000 },
    });
    await h.tick(60_000);

    // Across sessions the two deliveries DO overlap in time — two shells, no shared line — so
    // the assertion is per PTY: each got its own text and its own submit, and nothing else.
    expect(h.writes('s1')).toEqual(['alpha', 'CR']);
    expect(h.writes('s2')).toEqual(['bravo', 'CR']);
  });

  it('fires a live session even when a dead one is evaluated first', async () => {
    const h = harness();
    // s2 is known but has no PTY, and it is evaluated FIRST: the waiting branch must not
    // short-circuit the pass.
    armFor(h, 's2', 'bravo');
    armFor(h, 's1', 'alpha');
    await h.tick(60_000);

    expect(h.delivered).toEqual([{ sessionId: 's1', message: 'alpha' }]);
    expect(h.fired.map((f) => f.sessionId)).toEqual(['s1']);
    const held = h.scheduler.list().find((s) => s.sessionId === 's2');
    expect(held).toMatchObject({ state: 'waiting', nextAt: NOW + 60_000 });
  });

  it('does not hold one session behind another session settle window', async () => {
    const h = harness();
    h.alive.add('s2');
    armFor(h, 's1', 'alpha');
    armFor(h, 's2', 'bravo');
    await h.tick(59_000);
    // s1's PTY comes up a second before both are due, so only s1 owes a settle wait.
    h.scheduler.onPtyStart('s1');
    await h.tick(1_000);

    expect(h.delivered).toEqual([{ sessionId: 's2', message: 'bravo' }]);
    await h.tick(PTY_SETTLE_MS);
    expect(h.delivered).toEqual([
      { sessionId: 's2', message: 'bravo' },
      { sessionId: 's1', message: 'alpha' },
    ]);
  });

  it('sleeps until the settle expiry rather than spinning a zero-delay timer', async () => {
    const h = harness();
    armFor(h, 's1', 'alpha');
    await h.tick(59_000);
    h.scheduler.onPtyStart('s1');
    await h.tick(1_000);

    // Due, alive, but inside the settle window: evaluate() writes nothing and re-arms. Arming to
    // max(nextAt, now) === now would have setTimeout(0) call evaluate() straight back — a hot
    // loop on the main process for the rest of the window.
    expect(h.delivered).toHaveLength(0);
    expect(h.nextWaitMs()).toBe(PTY_SETTLE_MS - 1_000);
  });

  it('a stalled write on one session blocks only that session queue', async () => {
    let release: (v: DeliveryResult) => void = () => {};
    const stuck = new Promise<DeliveryResult>((r) => {
      release = r;
    });
    const seen: { sessionId: string; message: string }[] = [];
    const h = harness({
      deliver: async (job) => {
        seen.push({ sessionId: job.sessionId, message: job.action.message });
        return job.sessionId === 's1' ? stuck : OK;
      },
    });
    h.alive.add('s2');
    armFor(h, 's1', 'alpha');
    armFor(h, 's2', 'bravo-one');
    armFor(h, 's2', 'bravo-two');
    await h.tick(60_000);

    // s2's own queue drains both of its jobs while s1's write is still in the PTY.
    expect(seen.map((d) => d.message)).toEqual(['alpha', 'bravo-one', 'bravo-two']);
    expect(h.fired.map((f) => f.sessionId)).toEqual(['s2', 's2']);

    release(OK);
    await h.tick(0);
    expect(h.fired.map((f) => f.sessionId)).toEqual(['s2', 's2', 's1']);
    expect(h.fired.at(-1)).toMatchObject({ sessionId: 's1', delivered: true });
  });

  it('disposing one session leaves another session armed job alone', async () => {
    const h = harness();
    h.alive.add('s2');
    armFor(h, 's1', 'alpha');
    armFor(h, 's2', 'bravo');
    h.scheduler.onSessionDisposed('s1');
    await h.tick(60_000);

    expect(h.delivered).toEqual([{ sessionId: 's2', message: 'bravo' }]);
    expect(
      h.scheduler
        .list()
        .filter((s) => s.state !== 'cancelled')
        .map((s) => s.sessionId),
    ).toEqual(['s2']);
  });
});

describe('deferred pre-fire (R13)', () => {
  const deferAt = async (h: Harness, reason: string) => {
    h.setVerdict({ go: 'wait', reason });
    const r = resume(h, { resetAt: NOW + 60_000 });
    await h.tick(2 * 60_000);
    return r.ok ? r.job.id : '';
  };

  it('preFire wait → waiting with the reason, nothing written, no re-fire on its own', async () => {
    const h = harness();
    await deferAt(h, 'session busy');
    expect(h.scheduler.list()[0].state).toBe('waiting');
    expect(h.scheduler.list()[0].history.at(-1)).toMatchObject({
      state: 'waiting',
      reason: 'session busy',
    });
    expect(h.delivered).toHaveLength(0);
    expect(h.preFired).toHaveLength(1);

    await h.tick(HOUR);
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(h.preFired).toHaveLength(1);
    expect(h.delivered).toHaveLength(0);
  });

  it('recheck → go delivers', async () => {
    const h = harness();
    const id = await deferAt(h, 'session busy');
    h.setVerdict({ go: true });
    h.scheduler.recheck(id);
    await flush();
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
    expect(h.scheduler.list()[0].state).toBe('verifying');
  });

  it('recheck → wait again stays waiting with a new history entry', async () => {
    const h = harness();
    const id = await deferAt(h, 'session busy');
    h.scheduler.recheck(id);
    await flush();
    expect(h.preFired).toHaveLength(2);
    expect(h.scheduler.list()[0].state).toBe('waiting');
    expect(h.scheduler.list()[0].history.filter((e) => e.reason === 'session busy')).toHaveLength(
      2,
    );
    expect(h.delivered).toHaveLength(0);
  });

  it('recheck → false skips with the reason', async () => {
    const h = harness();
    const id = await deferAt(h, 'session busy');
    h.setVerdict({ go: false, reason: 'session kept working' });
    h.scheduler.recheck(id);
    await flush();
    expect(h.scheduler.list()[0].state).toBe('skipped');
    expect(h.scheduler.list()[0].history.at(-1)?.reason).toBe('session kept working');
    expect(h.delivered).toHaveLength(0);
  });

  it('recheck on a non-waiting job is a no-op', async () => {
    const h = harness();
    const r = resume(h, { proposed: true });
    const id = r.ok ? r.job.id : '';
    h.scheduler.recheck(id);
    await flush();
    expect(h.preFired).toHaveLength(0);
    expect(h.scheduler.list()[0].state).toBe('proposed');
  });
});

describe('R13 recheck, re-arm, onFired and projection', () => {
  const deferJob = async (h: Harness, reason: string) => {
    h.setVerdict({ go: 'wait', reason });
    const r = resume(h, { resetAt: NOW + 60_000 });
    await h.tick(2 * 60_000);
    return r.ok ? r.job.id : '';
  };

  const limitJob = (over: Partial<Job> = {}): Job => ({
    id: 'L1',
    sessionId: 's1',
    origin: 'limit',
    trigger: {
      kind: 'limit-reset',
      episodeId: 'e1',
      resetAt: NOW + 60_000,
      marginMs: RESET_MARGIN,
    },
    action: { kind: 'send', message: LIMIT_MESSAGE },
    nextAt: NOW + 60_000 + RESET_MARGIN,
    state: 'armed',
    attempts: 0,
    maxAttempts: 3,
    createdAt: NOW,
    history: [],
    ...over,
  });

  it('deferred → PTY down → recheck → PTY back → preFire runs again and delivers', async () => {
    const h = harness();
    const id = await deferJob(h, 'session busy');
    h.alive.delete('s1');
    h.setVerdict({ go: true });
    h.scheduler.recheck(id);
    expect(h.preFired).toHaveLength(1);

    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(PTY_SETTLE_MS);
    expect(h.preFired).toHaveLength(2);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
  });

  it('a job waiting on its PTY, re-armed by armResume, fires at the new nextAt', async () => {
    const h = harness();
    resume(h, { resetAt: NOW + 60_000 });
    h.alive.delete('s1');
    await h.tick(2 * 60_000);
    expect(h.scheduler.list()[0].state).toBe('waiting');

    const newNextAt = NOW + HOUR + RESET_MARGIN;
    const r = resume(h, { resetAt: NOW + HOUR });
    expect(r.ok && r.job.state).toBe('armed');
    expect(h.scheduler.list()[0].waitingSince).toBeUndefined();

    h.alive.add('s1');
    h.scheduler.onPtyStart('s1');
    await h.tick(newNextAt - 1 - h.now());
    expect(h.delivered).toHaveLength(0);
    await h.tick(1);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
    expect(h.now()).toBe(newNextAt);
  });

  it('a deferred job re-armed by armResume is not delivered by recheck before its new nextAt', async () => {
    const h = harness();
    const id = await deferJob(h, 'session busy');
    const newNextAt = NOW + 3 * HOUR + RESET_MARGIN;
    const r = resume(h, { resetAt: NOW + 3 * HOUR });
    expect(r.ok && r.job.id).toBe(id);
    expect(h.scheduler.list()[0].state).toBe('armed');

    h.setVerdict({ go: true });
    h.scheduler.recheck(id);
    await flush();
    expect(h.delivered).toHaveLength(0);

    await h.tick(newNextAt - h.now());
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
  });

  it('a limit delivery that succeeds raises onFired like a limit timer did', async () => {
    const h = harness();
    const r = resume(h);
    await h.tick(HOUR + RESET_MARGIN);
    expect(h.fired).toHaveLength(1);
    expect(h.fired[0]).toMatchObject({
      id: r.ok ? r.job.id : '',
      sessionId: 's1',
      delivered: true,
    });
  });

  it('sendOnce lets a rejected delivery propagate, and the session queue keeps going', async () => {
    let boom = true;
    const h = harness({
      deliver: async () => {
        if (boom) throw new Error('pty write failed');
        return OK;
      },
    });
    await expect(h.scheduler.sendOnce('s1', 'first')).rejects.toThrow('pty write failed');
    boom = false;
    expect(await h.scheduler.sendOnce('s1', 'second')).toBe(true);
  });

  it('a joined limit delivery is recorded in history and the job verifies', async () => {
    const h = harness();
    h.setDeliverResult({ ok: true, joined: true });
    resume(h);
    await h.tick(HOUR + RESET_MARGIN);
    expect(h.scheduler.list()[0].state).toBe('verifying');
    expect(h.scheduler.list()[0].history.map((e) => e.reason)).toContain(
      'lines joined (no bracketed paste)',
    );
  });

  it('an over-long message that reaches fire time fails with MESSAGE_TOO_LONG and is never delivered', async () => {
    const h = harness();
    h.scheduler.load([
      limitJob({ action: { kind: 'send', message: 'x'.repeat(MAX_MESSAGE_CHARS + 1) } }),
    ]);
    await h.tick(2 * 60_000);
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.list()[0].state).toBe('failed');
    expect(h.failed).toEqual([{ id: 'L1', reason: MESSAGE_TOO_LONG }]);
  });

  describe('toTimedMessage for limit jobs', () => {
    const withState = (state: JobState, history: Job['history'] = []) =>
      toTimedMessage(limitJob({ state, history }));

    it('proposed and terminal skipped/failed/cancelled have no row', () => {
      expect(withState('proposed')).toBe(null);
      expect(withState('skipped')).toBe(null);
      expect(withState('failed')).toBe(null);
      expect(withState('cancelled')).toBe(null);
    });

    it('armed and waiting project as armed and waiting', () => {
      expect(withState('armed')).toMatchObject({ state: 'armed', origin: 'limit' });
      expect(withState('waiting')).toMatchObject({ state: 'waiting', origin: 'limit' });
    });

    it('checking projects as done at the scheduled time, since nothing was delivered', () => {
      expect(withState('checking')).toMatchObject({
        state: 'done',
        firedCount: 1,
        nextAt: NOW + 60_000 + RESET_MARGIN,
      });
    });

    it('sending, verifying and done project as done at the last delivery time', () => {
      const history = [
        { at: NOW + 10, state: 'sending' as const },
        { at: NOW + 20, state: 'verifying' as const },
      ];
      for (const state of ['sending', 'verifying', 'done'] as const) {
        expect(withState(state, history)).toMatchObject({
          state: 'done',
          firedCount: 1,
          nextAt: NOW + 20,
        });
      }
    });
  });
});

describe('trigger guards, settle and expiry timers, lastFire parity', () => {
  const deferJob = async (h: Harness, reason: string) => {
    h.setVerdict({ go: 'wait', reason });
    const r = resume(h, { resetAt: NOW + 60_000 });
    await h.tick(2 * 60_000);
    return r.ok ? r.job.id : '';
  };

  it('set rejects an unknown trigger kind', () => {
    const h = harness();
    const trigger: TimedMessageInput['trigger'] = JSON.parse(
      '{"kind":"limit-reset","episodeId":"e","resetAt":1,"marginMs":0}',
    );
    expect(arm(h, { trigger })).toEqual({ ok: false, error: 'Unknown trigger.' });
    expect(h.scheduler.list()).toHaveLength(0);
  });

  it('set rejects a trigger whose time is not finite', () => {
    const h = harness();
    expect(arm(h, { trigger: { kind: 'in', delayMs: Number.POSITIVE_INFINITY } })).toEqual({
      ok: false,
      error: 'Unknown trigger.',
    });
    expect(arm(h, { trigger: { kind: 'in', delayMs: 9_000_000_000_000_000 } })).toEqual({
      ok: false,
      error: 'That time could not be read — use HH:MM.',
    });
    expect(h.scheduler.list()).toHaveLength(0);
  });

  it('set never adopts an id the caller invents', () => {
    const h = harness();
    const r = h.scheduler.set({
      sessionId: 's1',
      id: 'mine',
      message: 'x',
      trigger: { kind: 'in', delayMs: 60_000 },
    });
    expect(r.ok).toBe(true);
    expect(r.ok && r.job.id).not.toBe('mine');
  });

  it('a job with no repeats left is done without a delivery', async () => {
    const h = harness();
    h.scheduler.load([
      timeJob({
        id: 'z',
        trigger: { kind: 'every', everyMs: 1000, maxRepeats: 2 },
        firedCount: 2,
        nextAt: NOW + 1000,
      }),
    ]);
    await h.tick(1000);
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.list()[0].state).toBe('done');
  });

  it('recheck during the settle window leaves the job for the settle timer', async () => {
    const h = harness();
    const id = await deferJob(h, 'session busy');
    h.scheduler.onPtyStart('s1');
    h.setVerdict({ go: true });
    h.scheduler.recheck(id);
    expect(h.preFired).toHaveLength(1);
    await h.tick(PTY_SETTLE_MS);
    expect(h.preFired).toHaveLength(2);
    expect(h.delivered).toEqual([{ sessionId: 's1', message: LIMIT_MESSAGE }]);
  });

  it('a proposed limit job is expired by its own timer at resetAt + 24 h + 1 ms', async () => {
    const h = harness();
    resume(h, { resetAt: NOW + HOUR, proposed: true });
    expect(h.nextWaitMs()).toBe(HOUR + CATCHUP_MS.limit + 1);
    await h.tick(HOUR + CATCHUP_MS.limit + 1);
    expect(h.scheduler.list()[0].state).toBe('cancelled');
  });

  it('armResume refuses an over-long message and arms nothing', () => {
    const h = harness();
    expect(resume(h, { message: 'x'.repeat(MAX_MESSAGE_CHARS + 1) })).toEqual({
      ok: false,
      error: MESSAGE_TOO_LONG,
    });
    expect(h.scheduler.list()).toHaveLength(0);
  });

  // The expected values were measured against the pre-CON-11 TimerScheduler before it was removed.
  describe('lastFire parity with the TimerScheduler it replaced', () => {
    type Step = { tick: number } | { alive: boolean } | { ptyStart: true };

    async function runNew(steps: Step[]) {
      const h = harness();
      h.scheduler.set({
        sessionId: 's1',
        message: 'Continue',
        trigger: { kind: 'in', delayMs: 60_000 },
      });
      for (const step of steps) {
        if ('tick' in step) await h.tick(step.tick);
        else if ('alive' in step) {
          if (step.alive) h.alive.add('s1');
          else h.alive.delete('s1');
        } else {
          h.alive.add('s1');
          h.scheduler.onPtyStart('s1');
        }
      }
      const job = h.scheduler.list()[0];
      return toTimedMessage(job)?.lastFire;
    }

    it('on time: lastFire matches TimerScheduler', async () => {
      const steps: Step[] = [{ tick: 60_000 }];
      const expected = { at: NOW + 60_000, late: false, delivered: true };
      expect(await runNew(steps)).toEqual(expected);
    });

    it('late: lastFire matches TimerScheduler', async () => {
      const steps: Step[] = [
        { alive: false },
        { tick: 60_000 },
        { alive: true },
        { ptyStart: true },
        { tick: PTY_SETTLE_MS },
      ];
      const expected = { at: NOW + 60_000 + PTY_SETTLE_MS, late: true, delivered: true };
      expect(await runNew(steps)).toEqual(expected);
    });

    it('expired: lastFire matches TimerScheduler', async () => {
      const steps: Step[] = [
        { alive: false },
        { tick: 60_000 },
        { tick: CATCHUP_MS.manual + 1 },
        { alive: true },
        { ptyStart: true },
        { tick: PTY_SETTLE_MS },
      ];
      const expected = {
        at: NOW + 60_000 + CATCHUP_MS.manual + 1 + PTY_SETTLE_MS,
        late: true,
        delivered: false,
        reason: 'expired',
      };
      expect(await runNew(steps)).toEqual(expected);
    });
  });
});

describe('timers set on another device', () => {
  const setter = { person: 'guest', device: 'phone' };
  it('never treats a damaged stored setter as the local owner', async () => {
    const stored = JSON.stringify({
      version: 2,
      episodes: [],
      jobs: [{ ...timeJob({ nextAt: NOW }), setter: { person: 5 } }],
    });
    const { jobs } = parseSchedulerFile(stored, { maxAttempts: 3 });
    expect(jobs).toMatchObject([{ setter: null }]);
    const h = harness({ canSend: () => 'ok' });
    h.scheduler.load(jobs);
    await flush();
    expect(h.delivered).toEqual([]);
    expect(h.fired).toMatchObject([{ delivered: false, reason: 'accessEnded' }]);
  });
  it('checks Control even for a late fire after loading and reports lost access', async () => {
    const h = harness({ canSend: () => 'no_access' });
    h.scheduler.load([timeJob({ setter, nextAt: NOW - 1000 })]);
    await flush();
    expect(h.delivered).toEqual([]);
    expect(h.fired[0]).toMatchObject({ delivered: false, reason: 'accessEnded' });
    expect(toTimedMessage(h.scheduler.list()[0])?.lastFire?.reason).toBe('accessEnded');
  });
  it('uses the person who last edited or renewed the timer', () => {
    const h = harness();
    const input = {
      sessionId: 's1',
      message: 'Continue',
      trigger: { kind: 'in' as const, delayMs: 60000 },
    };
    h.scheduler.set(input, setter);
    const [job] = h.scheduler.list();
    expect(job.setter).toEqual(setter);
    h.scheduler.set({ ...input, id: job.id });
    expect(h.scheduler.list()[0].setter).toBeUndefined();
    h.scheduler.renewSchedule(job.id, setter);
    expect(h.scheduler.list()[0].setter).toEqual(setter);
  });
  it('checks an immediate send after the queue drains', async () => {
    let control = true;
    const h = harness({ canSend: () => (control ? 'ok' : 'no_access') });
    const sent = h.scheduler.sendOnce('s1', 'Continue', setter);
    control = false;
    expect(await sent).toBe(false);
    expect(h.delivered).toEqual([]);
  });
});

it('waits for fresh access and delivers before the late window closes', async () => {
  let verdict: 'stale' | 'ok' = 'stale';
  const h = harness({ canSend: () => verdict });
  h.scheduler.load([timeJob({ setter: { person: 'guest', device: 'phone' }, nextAt: NOW })]);
  await flush();
  expect(h.delivered).toEqual([]);
  expect(h.fired).toEqual([]);
  verdict = 'ok';
  h.scheduler.evaluate();
  await flush();
  expect(h.delivered).toHaveLength(1);
});

it('keeps a due timer while access is unknown even across the catch-up limit', async () => {
  let access: 'stale' | 'ok' = 'stale';
  const h = harness({ canSend: () => access });
  h.scheduler.load([timeJob({ setter: { person: 'guest', device: 'phone' }, nextAt: NOW })]);
  await flush();
  await h.tick(CATCHUP_MS.manual + 1);
  expect(h.delivered).toEqual([]);
  expect(h.fired).toEqual([]);
  access = 'ok';
  h.scheduler.evaluate();
  await flush();
  expect(h.delivered).toEqual([]);
  expect(h.fired).toMatchObject([{ delivered: false, reason: 'expired' }]);
});

it('ends the remaining repeats only after confirming lost access', async () => {
  let access: 'stale' | 'no_access' = 'stale';
  const h = harness({ canSend: () => access });
  h.scheduler.load([
    timeJob({
      setter: { person: 'guest', device: 'phone' },
      trigger: { kind: 'every', everyMs: 60_000, maxRepeats: 3 },
      nextAt: NOW,
    }),
  ]);
  await h.tick(65_000);
  expect(h.scheduler.list()[0]).toMatchObject({ state: 'waiting', firedCount: 0 });
  expect(h.fired).toEqual([]);
  access = 'no_access';
  h.scheduler.evaluate();
  await flush();
  expect(h.delivered).toEqual([]);
  expect(h.fired).toMatchObject([{ delivered: false, reason: 'accessEnded' }]);
  expect(h.scheduler.list()[0].state).toBe('done');
});

it('keeps the owner’s schedules after sign-out without localizing a guest’s schedules', async () => {
  const h = harness({ canSend: () => 'no_access' });
  h.scheduler.load([
    timeJob({ setter: { person: 'owner', device: 'phone' }, nextAt: NOW + 100 }),
    timeJob({ id: 'guest-timer', setter: { person: 'guest', device: 'other' }, nextAt: NOW + 100 }),
  ]);
  h.scheduler.keepOwnerTimers('owner', () => true);
  expect(h.scheduler.list()[0].setter).toBeUndefined();
  expect(h.scheduler.list()[1].setter).toEqual({ person: 'guest', device: 'other' });
  await h.tick(100);
  expect(h.delivered).toHaveLength(1);
});

it('does not paste the same timer twice when the writer withheld Enter', async () => {
  const h = harness({
    deliver: async () => ({ ok: false, reason: 'access unavailable after text' }),
  });
  h.scheduler.load([timeJob({ nextAt: NOW })]);
  await flush();
  expect(h.fired).toMatchObject([{ delivered: false, reason: 'accessUnavailable' }]);
  await h.tick(1000);
  expect(h.fired).toHaveLength(1);
});
