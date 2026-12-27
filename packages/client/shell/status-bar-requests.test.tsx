// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AttentionEntry } from '../../workspace/attention';
import { CHROME_STR } from './chrome-strings';
import { StatusBar } from './status-bar';
import type { StatusBarModel } from './status-bar-model';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from './workbench-chrome-state';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const noop = () => {};

function chrome(first: AttentionEntry | null): WorkbenchChromeContextValue {
  const status: StatusBarModel = {
    machine: 'This computer',
    branch: null,
    worktree: null,
    liveCount: 1,
    attentionCount: first ? 1 : 0,
    firstAttention: first,
    showCommandHint: false,
    waitingUntil: null,
  };
  return {
    rightOpen: false,
    rightTab: 'files',
    togglePanel: noop,
    openPanel: noop,
    status,
    commandHint: '',
    focusAttention: noop,
    update: {
      status: null,
      dismissed: false,
      dismiss: noop,
      reveal: noop,
      openNotes: noop,
    },
  };
}

function mount(node: ReactNode): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

function render(value: WorkbenchChromeContextValue): HTMLElement {
  return mount(
    <WorkbenchChromeProvider value={value}>
      <StatusBar />
    </WorkbenchChromeProvider>,
  );
}

const request: AttentionEntry = {
  key: 'request:r1',
  kind: 'request',
  sessionId: 's1',
  threadId: null,
  reason: null,
  handle: null,
  requestId: 'r1',
};

describe('StatusBar — requests', () => {
  it('adds the waiting countdown while a call waits on a request', () => {
    const base = chrome(request);
    const until = new Date(Date.now() + 58_000).toISOString();
    const host = render({ ...base, status: { ...base.status, waitingUntil: until } });
    const attn = host.querySelector('[data-status-item="attention"]');
    expect(attn?.textContent).toMatch(/0:5[78] waiting/);
  });
});
