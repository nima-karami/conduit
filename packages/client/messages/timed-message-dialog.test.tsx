// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSAGE_TOO_LONG } from '../../workspace/messages/message-text';
import type { TimedMessage } from '../../workspace/messages/timed-messages';
import type { Session } from '../../workspace/types';
import { TimedMessageDialog } from './timed-message-dialog';
import * as store from './timer-store';

const { armTimedMessage, sendTimedMessageNow } = store;
const { rows } = store as unknown as { rows: TimedMessage[] };

vi.mock('./timer-store', () => {
  const snapshot = { schedules: [], loaded: true, offer: null };
  const rows: TimedMessage[] = [];
  return {
    armTimedMessage: vi.fn(),
    cancelTimedMessage: vi.fn(),
    getTimerSnapshot: () => snapshot,
    renewTimedMessage: vi.fn(),
    resolveLimitOffer: vi.fn(),
    schedulesFor: () => rows,
    rows,
    sendMessageOnce: vi.fn(),
    sendTimedMessageNow: vi.fn(),
    subscribeTimers: () => () => {},
  };
});

vi.mock('../terminal/terminal-bus', () => ({
  hasRegisteredTerminal: () => true,
  subscribeTerminalBus: () => () => {},
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

let host: HTMLDivElement | null = null;
let root: Root | null = null;

const onClose = vi.fn();
const requestConfirm = vi.fn();

beforeEach(() => {
  vi.mocked(armTimedMessage).mockClear();
  onClose.mockClear();
  requestConfirm.mockClear();
});

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

const SESSION = { id: 's1', name: 'api fix' } as Session;

async function render() {
  host = document.createElement('div');
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  await act(async () => {
    r.render(
      createElement(TimedMessageDialog, {
        session: SESSION,
        onClose,
        requestConfirm,
      }),
    );
  });
}

function q<T extends Element>(sel: string): T {
  const el = document.body.querySelector<T>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
}

it('says a message may not have arrived, and sends it again when asked', async () => {
  rows.push({
    id: 'tm-1',
    sessionId: 's1',
    message: 'Run the tests',
    kind: 'once',
    nextAt: 1,
    maxRepeats: 1,
    firedCount: 0,
    state: 'done',
    origin: 'manual',
    createdAt: 0,
    lastFire: { at: 1, late: false, delivered: false, reason: 'unconfirmed' },
  });
  try {
    await render();
    const row = q<HTMLElement>('.tmdlg__row');
    expect(row.textContent).toContain('Maybe not delivered');
    const again = [...row.querySelectorAll('button')].find((b) => b.textContent === 'Send again');
    await act(async () => again?.click());
    expect(sendTimedMessageNow).toHaveBeenCalledExactlyOnceWith('tm-1');
  } finally {
    rows.length = 0;
  }
});

it('says that a message went out while it was edited, and only then offers to send it again', async () => {
  const row: TimedMessage = {
    id: 'tm-1',
    sessionId: 's1',
    message: 'Run the tests',
    kind: 'once',
    nextAt: Date.now() + 60_000,
    maxRepeats: 1,
    firedCount: 0,
    state: 'armed',
    origin: 'manual',
    createdAt: 0,
  };
  rows.push(row);
  const composer = () => q<HTMLElement>('.tmdlg__composer').textContent;
  try {
    await render();
    const edit = [...q('.tmdlg__row').querySelectorAll('button')].find(
      (b) => b.textContent === 'Edit',
    );
    await act(async () => edit?.click());
    expect(composer()).toContain('Save');
    expect(composer()).not.toContain('was sent');
    rows[0] = { ...row, state: 'done', firedCount: 1 };
    await typeInto(messageBox(), 'Run all tests');
    expect(composer()).toContain('This was sent while you edited it.');
    expect(composer()).toContain('Send again');
  } finally {
    rows.length = 0;
  }
});

async function typeInto(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function key(el: Element, k: string, init: KeyboardEventInit = {}): Promise<boolean> {
  let notPrevented = false;
  await act(async () => {
    notPrevented = el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
  return notPrevented;
}

function messageBox(): HTMLTextAreaElement {
  const box = document.body.querySelector<HTMLTextAreaElement>('textarea.tmdlg__input');
  expect(box).not.toBeNull();
  if (!box) throw new Error('no message textarea');
  return box;
}

function armButton(): HTMLButtonElement {
  const btn = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === 'Schedule',
  );
  if (!btn) throw new Error('no Schedule button');
  return btn;
}

describe('TimedMessageDialog composer', () => {
  it('renders a textarea for the message', async () => {
    await render();
    const label = q<HTMLLabelElement>('label.tmdlg__label');
    const box = messageBox();
    expect(label.htmlFor).toBe(box.id);
  });

  it('Enter inserts a newline, Ctrl+Enter schedules', async () => {
    await render();
    const box = messageBox();
    await typeInto(box, 'line1');
    expect(await key(box, 'Enter')).toBe(true);
    expect(armTimedMessage).not.toHaveBeenCalled();
    await typeInto(box, 'line1\nline2');
    expect(await key(box, 'Enter', { ctrlKey: true })).toBe(false);
    expect(vi.mocked(armTimedMessage)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(armTimedMessage).mock.calls[0][0]).toMatchObject({
      sessionId: 's1',
      message: 'line1\nline2',
    });
  });

  it('Cmd+Enter arms from the message field', async () => {
    await render();
    const box = messageBox();
    await typeInto(box, 'cmd');
    expect(await key(box, 'Enter', { metaKey: true })).toBe(false);
    expect(vi.mocked(armTimedMessage)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(armTimedMessage).mock.calls[0][0]).toMatchObject({ message: 'cmd' });
  });

  it('closing over the limit asks before discarding the text', async () => {
    await render();
    await typeInto(messageBox(), 'b'.repeat(16_001));
    await act(async () => {
      q<HTMLButtonElement>('.tmdlg__close').dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(requestConfirm).toHaveBeenCalledTimes(1);
    const state = requestConfirm.mock.calls[0][0] as { title: string; message: string };
    expect(state.title).toBe('Discard this message');
    expect(state.message).toBe(`Close without scheduling "${'b'.repeat(40)}…"?`);
  });

  it('plain Enter in the delay field arms', async () => {
    await render();
    const delay = q<HTMLInputElement>('input[aria-label="Delay"]');
    expect(await key(delay, 'Enter')).toBe(false);
    expect(vi.mocked(armTimedMessage)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(armTimedMessage).mock.calls[0][0]).toMatchObject({
      sessionId: 's1',
      message: 'Continue',
    });
  });

  it('shows the count only near the limit', async () => {
    await render();
    await typeInto(messageBox(), 'a'.repeat(14_399));
    expect(document.body.textContent).not.toContain('/ 16,000');
    await typeInto(messageBox(), 'a'.repeat(14_400));
    expect(document.body.textContent).toContain('14,400 / 16,000');
  });

  it('says nothing the controls already say', async () => {
    await render();
    const text = document.body.textContent ?? '';
    expect(text).toContain('First send ');
    expect(text).not.toMatch(/—|Send now delivers|Nothing armed|\bArm\b/);
    expect(q('.tmdlg__title').textContent).toMatch(/^Timed messages \S/);
    expect(document.querySelector('.tmdlg__list')).toBeNull();
  });

  it('over the limit disables Schedule and shows the hint', async () => {
    await render();
    const box = messageBox();
    await typeInto(box, 'a'.repeat(16_001));
    expect(armButton().disabled).toBe(true);
    const [countRef, hintRef] = (box.getAttribute('aria-describedby') ?? '').split(' ');
    const hint = document.getElementById(hintRef ?? '');
    expect(hint?.textContent).toBe(MESSAGE_TOO_LONG);
    expect(hint?.classList.contains('tmdlg__hint--error')).toBe(false);
    const count = document.getElementById(countRef ?? '');
    expect(count?.textContent).toBe('16,001 / 16,000');
    expect(count?.classList.contains('tmdlg__hint--error')).toBe(true);
    await key(box, 'Enter', { ctrlKey: true });
    expect(armTimedMessage).not.toHaveBeenCalled();
  });
});
