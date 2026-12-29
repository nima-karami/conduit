import { describe, expect, it, vi } from 'vitest';
import {
  __resetToastsForTest,
  dismissToast,
  getErrorHistory,
  getErrorNews,
  getToastsSnapshot,
  pushToast,
  readErrorNews,
  subscribeToasts,
} from './toast-store';

it('bounds error toasts and news and repeats only the same message and code', () => {
  __resetToastsForTest();
  const message = 'm'.repeat(600);
  const code = 'c'.repeat(200);
  const error = { message, code, variant: 'error', durationMs: 0 } as const;
  pushToast(error);
  pushToast({ ...error, code: 'distinct' });
  const repeat = pushToast(error);
  expect(getErrorNews()).toMatchObject([{ id: repeat }, { code: 'distinct' }]);
  for (const record of [getErrorNews()[0], getToastsSnapshot()[0]]) {
    expect(record?.message).toHaveLength(300);
    expect(record?.code).toHaveLength(100);
  }
});
it('keeps the newest 50 distinct errors and moves read ones to History', () => {
  __resetToastsForTest();
  const raise = (message: string) => pushToast({ message, variant: 'error', durationMs: 0 });
  for (let i = 0; i < 51; i++) raise(`Error ${i}`);
  const latest = raise('Error 1');
  expect(getErrorNews()).toHaveLength(50);
  expect(getErrorNews()[0].id).toBe(latest);
  expect(getErrorNews().filter(({ message }) => message === 'Error 1')).toHaveLength(1);
  expect(getErrorNews().some(({ message }) => message === 'Error 0')).toBe(false);
  const undo = readErrorNews([latest]);
  expect(getErrorHistory().map(({ id }) => id)).toEqual([latest]);
  expect(getErrorNews()).toHaveLength(49);
  undo();
  expect(getErrorHistory()).toEqual([]);
  expect(getErrorNews()[0].id).toBe(latest);
});

describe('toast-store — push / dismiss / subscribe', () => {
  it('push adds a toast and notifies subscribers', () => {
    __resetToastsForTest();
    const seen = vi.fn();
    const off = subscribeToasts(seen);
    pushToast({ message: 'saved failed', variant: 'error', durationMs: 0 });
    expect(getToastsSnapshot()).toHaveLength(1);
    expect(getToastsSnapshot()[0].message).toBe('saved failed');
    expect(getToastsSnapshot()[0].variant).toBe('error');
    expect(seen).toHaveBeenCalled();
    off();
  });

  it('returns a stable snapshot reference until the list changes', () => {
    __resetToastsForTest();
    const a = getToastsSnapshot();
    expect(getToastsSnapshot()).toBe(a); // no change -> same reference
    pushToast({ message: 'x', variant: 'info', durationMs: 0 });
    expect(getToastsSnapshot()).not.toBe(a); // changed -> new reference
  });

  it('dismiss removes the toast by id', () => {
    __resetToastsForTest();
    const id = pushToast({ message: 'gone soon', variant: 'info', durationMs: 0 });
    expect(getToastsSnapshot()).toHaveLength(1);
    dismissToast(id);
    expect(getToastsSnapshot()).toHaveLength(0);
  });

  it('dismissing an unknown id is a harmless no-op', () => {
    __resetToastsForTest();
    pushToast({ message: 'stays', variant: 'info', durationMs: 0 });
    expect(() => dismissToast('nope')).not.toThrow();
    expect(getToastsSnapshot()).toHaveLength(1);
  });

  it('auto-dismisses after the duration elapses', () => {
    vi.useFakeTimers();
    __resetToastsForTest();
    pushToast({ message: 'auto', variant: 'info', durationMs: 5000 });
    expect(getToastsSnapshot()).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(getToastsSnapshot()).toHaveLength(0);
    vi.useRealTimers();
  });

  it('assigns distinct ids to successive toasts', () => {
    __resetToastsForTest();
    const id1 = pushToast({ message: 'a', variant: 'info', durationMs: 0 });
    const id2 = pushToast({ message: 'b', variant: 'info', durationMs: 0 });
    expect(id1).not.toBe(id2);
  });
});

describe('toast actions', () => {
  it('carries an optional single action through to the snapshot', () => {
    __resetToastsForTest();
    const run = vi.fn();
    pushToast({
      message: 'Scheduled: Continue at 11:10 PM',
      variant: 'info',
      durationMs: 0,
      action: { label: 'Undo', run },
    });
    const [toast] = getToastsSnapshot();
    expect(toast.action?.label).toBe('Undo');
    toast.action?.run();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('leaves action undefined when none was given', () => {
    __resetToastsForTest();
    pushToast({ message: 'plain', variant: 'info', durationMs: 0 });
    expect(getToastsSnapshot()[0].action).toBeUndefined();
  });
});
