// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AttentionEntry } from '../../src/attention';
import { createRemoteRequests } from '../../src/conduit-mcp/remote-requests';
import type { RequestMirror } from '../../src/contracts/link-protocol';
import type { StatusBarModel } from '../../src/status-bar-model';
import { CHROME_STR } from '../../webview/chrome-strings';
import { PermissionsRequestBody } from '../../webview/components/permissions-request-body';
import { RequestTemplate } from '../../webview/components/request-template';
import { StatusBar } from '../../webview/components/status-bar';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from '../../webview/workbench-chrome-state';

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
    presence: null,
    setAway: () => {},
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

  it('opens the Away menu, and choosing Until I am back sets away with no end', () => {
    const calls: Array<[boolean, string | null]> = [];
    const host = render({
      ...chrome(null),
      presence: { state: 'here', since: new Date().toISOString(), until: null, lastAway: null },
      setAway: (away, until) => calls.push([away, until]),
    });
    const away = host.querySelector<HTMLButtonElement>('[data-status-item="away"]');
    expect(away?.textContent).toBe(CHROME_STR.away);
    act(() => away?.click());
    const items = [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const back = items.find((i) => i.textContent?.includes("Until I'm back"));
    act(() => back?.click());
    expect(calls).toEqual([[true, null]]);
  });

  it('shows the Away end time while away', () => {
    const until = new Date(2026, 10, 15, 9, 0).toISOString();
    const host = render({
      ...chrome(null),
      presence: { state: 'away', since: new Date().toISOString(), until, lastAway: null },
    });
    expect(host.querySelector('[data-status-item="away"]')?.textContent).toBe('Away until 09:00');
  });
});

const remotePermission = { tool: 'send_input', why: 'type into a helper', grantable: true };
const renderPermission = (
  opts: { detail?: string; sessionShown?: boolean; old?: boolean; stale?: boolean } = {},
) => {
  const host = mount(
    <PermissionsRequestBody
      kind="remote"
      requestId="r1@awby"
      machineName="Awby"
      permission={{
        ...remotePermission,
        detail: opts.detail,
        choices: [{ who: 'session', on: 'target', for: 'session-end' }],
      }}
      ownerAnswerSupported={!opts.old}
      onOpenTerminal={opts.sessionShown ? noop : undefined}
      stale={opts.stale ?? false}
      answerable
      answer={async () => ({ ok: false, reason: 'not_answerable', message: '', request: null })}
    />,
  );
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === text);
  return { host, button };
};

describe('linked permission request', () => {
  it('shows the whole detail as text in its own keyboard-scrollable box', () => {
    const detail = 'text: "<img src=example>"\n' + 'the full call\n'.repeat(200);
    const { host, button } = renderPermission({ detail });
    const box = host.querySelector('pre');
    expect(box?.textContent).toBe(detail);
    expect(box?.querySelector('img')).toBeNull();
    expect(box?.tabIndex).toBe(0);
    expect(box?.style.overflow).toBe('auto');
    expect(button('Allow once')).toBeDefined();
    act(() => button('Allow…')?.click());
    expect([...host.querySelectorAll('label')].map((label) => label.textContent)).toEqual([
      'Who',
      'On',
      'For',
    ]);
  });

  it.each([
    {
      opts: { sessionShown: true },
      message: 'The full request is only in Conduit on Awby.',
      open: true,
    },
    { opts: {}, message: 'no Conduit window on Awby shows it', open: false },
    {
      opts: { old: true },
      message: 'Update Conduit on Awby to allow this from here.',
      open: false,
    },
  ])('shows Deny and the applicable reason without detail', ({ opts, message, open }) => {
    const { host, button } = renderPermission(opts);
    expect(host.textContent).toContain(message);
    expect(button('Deny')).toBeDefined();
    expect(button('Allow once')).toBeUndefined();
    expect(button('Allow…')).toBeUndefined();
    expect(button('Open on Awby') !== undefined).toBe(open);
  });

  it('keeps offline permissions visible with disabled answers', () => {
    const { host, button } = renderPermission({ detail: 'whole call', stale: true });
    expect(host.textContent).toContain('Awby is offline');
    expect(button('Allow once')?.disabled).toBe(true);
  });

  it('names the machine which answered an ended row', () => {
    const request: RequestMirror = {
      id: 'r1',
      kind: 'confirm',
      title: 'Continue?',
      body: '',
      options: [],
      multi: false,
      draft: null,
      priority: 'normal',
      createdAt: new Date().toISOString(),
      expiresAt: null,
      requester: 'you',
      state: 'answered',
      answer: { outcome: 'approved', at: new Date().toISOString(), by: 'you' },
      permission: null,
    };
    const views = createRemoteRequests({ onChanged: noop, machineNameOf: () => undefined });
    views.apply('awby', 1, [request], 'Awby', 15);
    const [row] = views.views();
    const host = mount(
      <RequestTemplate
        request={row}
        sessionName=""
        mode="popup"
        moreCount={0}
        now={Date.now()}
        onSend={async () => ({ ok: true, request: row })}
        onNext={noop}
        onOpenAsTab={noop}
        onOpenTerminal={noop}
      />,
    );
    expect(host.textContent).toContain('Answered on Awby');
  });
});
