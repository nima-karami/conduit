// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LauncherDTO } from '../../src/launchers';
import type { NewSessionPrefill, SeedContext } from '../../src/new-session-seed';
import type { OsOpenPicker } from '../../src/os-open';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';
import type { AgentDefinition, BriefError, Project } from '../../src/types';
import { BRIEF_STR } from '../../webview/role-brief-strings';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(m: HostToWebview) => void>(),
}));

vi.mock('../../webview/bridge', () => ({
  post: (m: WebviewToHost) => h.posted.push(m),
  subscribe: (cb: (m: HostToWebview) => void) => {
    h.listeners.add(cb);
    return () => h.listeners.delete(cb);
  },
}));

import {
  NewSessionModal,
  type NewSessionModalProps,
} from '../../webview/components/new-session-modal';

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const agent = (id: string, label: string, command = id): AgentDefinition => ({
  id,
  label,
  command,
  args: [],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
});

const AGENTS = [
  agent('shell:pwsh', 'PowerShell 7'),
  agent('shell:cmd', 'Command Prompt'),
  agent('cli:claude', 'claude'),
  agent('cli:codex', 'codex'),
  agent('custom:aider', 'aider'),
];
const LAUNCHERS: LauncherDTO[] = [
  { id: 'shell:pwsh', kind: 'shell', uses: 0 },
  { id: 'shell:cmd', kind: 'shell', uses: 0 },
  { id: 'cli:claude', kind: 'cli', uses: 0 },
  { id: 'cli:codex', kind: 'cli', uses: 0 },
  { id: 'custom:aider', kind: 'custom', uses: 0 },
];
const PROJECTS: Project[] = [{ id: 'p1', name: 'RMB pipeline', order: 0 }];

const ctx = (over: Partial<SeedContext> = {}): SeedContext => ({
  active: undefined,
  sessions: [],
  projects: PROJECTS,
  repos: [],
  agents: AGENTS,
  launchers: LAUNCHERS,
  defaultAgentId: '',
  ...over,
});

let host: HTMLDivElement;
let root: Root | null = null;
const onClose = vi.fn();
const onStarted = vi.fn();

async function render(
  prefill: NewSessionPrefill,
  c: SeedContext = ctx(),
  osOpen?: OsOpenPicker,
  remote?: NewSessionModalProps['remote'],
) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      createElement(NewSessionModal, { prefill, ctx: c, osOpen, remote, onClose, onStarted }),
    );
  });
}

async function rerender(prefill: NewSessionPrefill, c: SeedContext) {
  await act(async () => {
    root?.render(createElement(NewSessionModal, { prefill, ctx: c, onClose, onStarted }));
  });
}

async function emit(m: HostToWebview) {
  await act(async () => {
    for (const l of [...h.listeners]) l(m);
  });
}

const postedOf = <T extends WebviewToHost['type']>(type: T) =>
  h.posted.filter((m): m is Extract<WebviewToHost, { type: T }> => m.type === type);
const last = <T extends WebviewToHost['type']>(type: T) => postedOf(type).at(-1);

/** Answer every probe posted so far: each path present unless listed missing. */
async function answerProbes(missing: string[] = []) {
  for (const p of postedOf('folder:probe')) {
    await emit({
      type: 'folder:probeResult',
      requestId: p.requestId,
      results: p.paths.map((path) => ({ path, exists: !missing.includes(path) })),
    });
  }
}

type PreviewReply = Extract<HostToWebview, { type: 'launch:previewResult' }>;
async function answerPreview(extra: Partial<PreviewReply> = {}) {
  const req = last('launch:preview');
  if (!req) throw new Error('no preview request');
  const flags = req.roots.flatMap((r) => ['--add-dir', r]);
  await emit({
    type: 'launch:previewResult',
    requestId: req.requestId,
    cwd: req.home,
    command: 'C:\\b\\claude.exe',
    args: flags,
    display: ['claude', ...flags].join(' '),
    skippedAddDirRoots: [],
    ...extra,
  });
}

const q = <T extends Element = HTMLElement>(sel: string) => document.body.querySelector<T>(sel);
const qa = (sel: string) => [...document.body.querySelectorAll<HTMLElement>(sel)];
const startBtn = () =>
  qa('.ns__foot button').find((b) => b.textContent === 'Start session') as HTMLButtonElement;
const names = () => qa('.ns-folder .ns-folder__name').map((n) => n.textContent);

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('nothing to click');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    (el as HTMLElement).click();
  });
}

async function key(el: Element | null | undefined, k: string) {
  if (!el) throw new Error('no key target');
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
}

async function type(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error('no input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = StubResizeObserver;
});

beforeEach(() => {
  h.posted.length = 0;
  h.listeners.clear();
  onClose.mockReset();
  onStarted.mockReset();
});

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
  document.body.innerHTML = '';
});

describe('NewSessionModal', () => {
  it('opening posts launchers:rescan, one folder:probe, one launch:preview', async () => {
    await render({ home: '/w/a', roots: ['/w/b'] });
    expect(postedOf('launchers:rescan')).toHaveLength(1);
    expect(postedOf('folder:probe').map((m) => m.paths)).toEqual([['/w/a', '/w/b']]);
    expect(postedOf('launch:preview')).toHaveLength(1);
    expect(last('launch:preview')).toMatchObject({ home: '/w/a', roots: ['/w/b'] });
  });

  it('row shows claude, codex, Shell with no history', async () => {
    const noCustom = ctx({ launchers: LAUNCHERS.filter((l) => l.kind !== 'custom') });
    await render({ home: '/w/a' }, noCustom);
    expect(qa('.ns-launch .ns-pill').map((p) => p.textContent)).toEqual([
      'claude',
      'codex',
      'Shell',
    ]);
    expect(q('.ns-pill[aria-checked="true"]')?.textContent).toBe('Shell');
    expect(q('.ns-pill[aria-checked="true"]')?.classList.contains('ns-pill--on')).toBe(true);
  });

  it('focus lands on the selected pill on open, not the first one', async () => {
    await render({ home: '/w/a', agentId: 'cli:codex' });
    expect(document.activeElement?.textContent).toBe('codex');
  });

  it('More opens with the header and tags, a second click closes it', async () => {
    await render({ home: '/w/a' });
    const more = q('.ns-more');
    await click(more);
    expect(more?.getAttribute('aria-expanded')).toBe('true');
    expect(q('.ns-more-menu [role="group"]')?.getAttribute('aria-label')).toBe(
      'Found on this machine',
    );
    expect(q('.ns-more__head')?.textContent).toBe('Found on this machine');
    expect(
      qa('.ns-more__item').map((r) => [
        r.querySelector('.ns-more__label')?.textContent,
        r.querySelector('.ns-more__tag')?.textContent,
      ]),
    ).toEqual([['Command Prompt', 'shell']]);
    expect(qa('.ns-more-menu [role^="menuitem"]').at(-1)?.textContent).toBe('+ Custom command…');
    // Sized by its labels, not a fixed box: Neon's uppercase tracking clipped them (QA F3).
    const menuStyle = q('.ns-more-menu')?.style;
    expect([menuStyle?.width, menuStyle?.minWidth]).toEqual(['', '210px']);
    await click(more);
    expect(q('.ns-more-menu')).toBeNull();
    expect(more?.getAttribute('aria-expanded')).toBe('false');
  });

  it('a More pick shows as an extra selected pill', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-more'));
    await click(qa('.ns-more__item')[0]);
    expect(q('.ns-pill[aria-checked="true"]')?.textContent).toBe('Command Prompt');
    expect(last('launch:preview')?.agentId).toBe('shell:cmd');
  });

  it('Enter in the custom Command input does not start', async () => {
    await render({ home: '/w/a' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(q('.ns-more'));
    await click(q('.ns-more__custom'));
    const input = q<HTMLInputElement>('input[aria-label="Command"]');
    expect(input).not.toBeNull();
    await key(input, 'Enter');
    expect(postedOf('openRepo')).toHaveLength(0);
  });

  it('custom command success selects the new launcher; an error shows inline', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-more'));
    await click(q('.ns-more__custom'));
    await type(q<HTMLInputElement>('input[aria-label="Command"]'), 'aider --x');
    await act(async () => q<HTMLFormElement>('form.ns-custom')?.requestSubmit());
    const req = last('launcher:addCustom');
    expect(req?.commandLine).toBe('aider --x');
    await emit({
      type: 'launcher:added',
      requestId: req?.requestId ?? -1,
      error: 'Can\'t find "aider" on PATH',
    });
    expect(q('.ns-custom__error')?.textContent).toBe('Can\'t find "aider" on PATH');
    await act(async () => q<HTMLFormElement>('form.ns-custom')?.requestSubmit());
    const again = last('launcher:addCustom');
    await emit({ type: 'launcher:added', requestId: again?.requestId ?? -1, id: 'custom:aider' });
    expect(q('form.ns-custom')).toBeNull();
    expect(q('.ns-pill[aria-checked="true"]')?.textContent).toBe('aider');
  });

  it('Enter on the frame starts once; a second Enter while starting posts nothing', async () => {
    await render({ home: '/w/a', roots: ['/w/b'], agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    const frame = q('.modal.ns');
    await key(frame, 'Enter');
    await key(frame, 'Enter');
    expect(postedOf('openRepo')).toHaveLength(1);
    expect(last('openRepo')).toMatchObject({
      path: '/w/a',
      roots: ['/w/b'],
      agentId: 'cli:claude',
    });
    expect(startBtn().disabled).toBe(true);
    const req = last('openRepo');
    await emit({
      type: 'openRepo:result',
      requestId: req?.requestId ?? -1,
      sessionId: 's1',
      droppedRoots: [],
    });
    expect(onStarted).toHaveBeenCalledWith('s1', []);
  });

  it('Enter after a fast success, before the dialog unmounts, posts nothing (Re-QA F1)', async () => {
    await render({ home: '/w/a', agentId: 'cli:codex' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    const frame = q('.modal.ns');
    await key(frame, 'Enter');
    await emit({
      type: 'openRepo:result',
      requestId: last('openRepo')?.requestId ?? -1,
      sessionId: 's1',
      droppedRoots: [],
    });
    for (let i = 0; i < 5; i++) await key(frame, 'Enter');
    await click(startBtn());
    expect(postedOf('openRepo')).toHaveLength(1);
    expect(onStarted).toHaveBeenCalledTimes(1);
  });

  it('a failed start re-arms Start', async () => {
    await render({ home: '/w/a', agentId: 'cli:codex' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    const frame = q('.modal.ns');
    await key(frame, 'Enter');
    await emit({
      type: 'openRepo:result',
      requestId: last('openRepo')?.requestId ?? -1,
      droppedRoots: [],
      error: 'home-missing',
    });
    await key(frame, 'Enter');
    expect(postedOf('openRepo')).toHaveLength(2);
  });

  it('Enter on a pill starts; Enter on another button does not', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await key(q('.ns-folders__add'), 'Enter');
    expect(postedOf('openRepo')).toHaveLength(0);
    await key(q('.ns-pill[aria-checked="true"]'), 'Enter');
    expect(postedOf('openRepo')).toHaveLength(1);
  });

  it('missing home disables Start with Home folder not found', async () => {
    await render({ home: '/w/gone', roots: ['/w/b'] });
    await answerProbes(['/w/gone']);
    await answerBriefPreview();
    expect(startBtn().disabled).toBe(true);
    expect(q('.ns__reason')?.textContent).toBe('Home folder not found');
    expect(startBtn().getAttribute('aria-describedby')).toBe(q('.ns__reason')?.id);
    expect(q('.ns-folder--home .ns-folder__missing')?.textContent).toBe('Not found');
  });

  it('a missing attached root shows Not found, keeps ×, hides Make home, and is still sent', async () => {
    await render({ home: '/w/a', roots: ['/w/gone'], agentId: 'cli:claude' });
    await answerProbes(['/w/gone']);
    await answerBriefPreview();
    await answerPreview();
    const row = qa('.ns-folder')[1];
    expect(row.querySelector('.ns-folder__missing')?.textContent).toBe('Not found');
    expect(row.querySelector('.ns-folder__make')).toBeNull();
    expect(row.querySelector('.ns-folder__remove')).not.toBeNull();
    await click(startBtn());
    expect(last('openRepo')?.roots).toEqual(['/w/gone']);
  });

  it('preview skippedAddDirRoots → Start disabled, message names the folder', async () => {
    await render({ home: '/w/a', roots: ['D:\\x&y'], agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview({ command: 'C:\\npm\\claude.cmd', skippedAddDirRoots: ['D:\\x&y'] });
    expect(startBtn().disabled).toBe(true);
    expect(q('.ns__reason')?.textContent).toBe(
      'claude is a .cmd shim and can\'t take "x&y" (contains &). Rename the folder or use an .exe install.',
    );
    await click(startBtn());
    await key(q('.modal.ns'), 'Enter');
    expect(postedOf('openRepo')).toHaveLength(0);
  });

  it('Start before the preview for a newly added x&y answers posts no openRepo (review S4)', async () => {
    const repos = [{ path: 'D:\\x&y', name: 'x&y', lastOpened: 2 }];
    await render({ home: '/w/a', agentId: 'cli:claude' }, ctx({ repos }));
    await answerProbes();
    await answerBriefPreview();
    await answerPreview({ command: 'C:\\npm\\claude.cmd' });
    expect(startBtn().disabled).toBe(false);
    await click(q('.ns-folders__add'));
    await click(qa('.ns-addmenu__item')[0]);
    expect(names()).toEqual(['a', 'x&y']);
    expect(startBtn().disabled).toBe(true);
    await click(startBtn());
    await key(q('.modal.ns'), 'Enter');
    expect(postedOf('openRepo')).toHaveLength(0);
    await answerPreview({ command: 'C:\\npm\\claude.cmd', skippedAddDirRoots: ['D:\\x&y'] });
    expect(startBtn().disabled).toBe(true);
    expect(q('.ns__reason')?.textContent).toMatch(/^claude is a \.cmd shim/);
  });

  it("an unresolvable launcher shows Can't resolve and disables Start (QA F1)", async () => {
    await render({ home: '/w/a', roots: ['/w/b'], agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview({
      error: 'unresolvable',
      command: 'claude',
      cwd: undefined,
      args: undefined,
      display: undefined,
    });
    expect(q('.ns-preview')?.textContent).toBe("Can't resolve claude: claude isn't on PATH");
    expect(startBtn().disabled).toBe(true);
    expect(q('.ns__reason')?.textContent).toBe("Can't resolve claude: claude isn't on PATH");
    await key(q('.modal.ns'), 'Enter');
    expect(postedOf('openRepo')).toHaveLength(0);
  });

  it('removing the chip → openRepo without projectId', async () => {
    const active = {
      id: 's0',
      name: 's0',
      agentId: 'shell:pwsh',
      home: '/w/a',
      roots: [],
      projectId: 'p1',
      status: 'running' as const,
      createdAt: 1,
      lastActiveAt: 1,
    };
    await render({ home: '/w/a' }, ctx({ active, sessions: [active] }));
    expect(q('.ns-chip__body')?.textContent).toBe('in RMB pipeline');
    await click(q('button[aria-label="Remove from space"]'));
    expect(q('.ns-chip--none')?.textContent).toBe('No space');
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    expect(postedOf('openRepo')).toHaveLength(1);
    expect(last('openRepo')?.projectId ?? null).toBeNull();
  });

  it('picking a project → openRepo projectId', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-chip--none'));
    const item = qa('.ns-projects [role="menuitemradio"]').find(
      (b) => b.textContent === 'RMB pipeline',
    );
    await click(item);
    expect(q('.ns-chip__body')?.getAttribute('aria-label')).toBe('Space: RMB pipeline');
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    expect(last('openRepo')?.projectId).toBe('p1');
  });

  it('pending project → project:create then openRepo with the new id', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-chip--none'));
    await click(q('.ns-projects__new'));
    const input = q<HTMLInputElement>('input[aria-label="Space name"]');
    await type(input, '  Fresh one ');
    await key(input, 'Enter');
    expect(q('.ns-chip--pending .ns-chip__body')?.textContent).toBe('in Fresh one');
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    expect(postedOf('openRepo')).toHaveLength(0);
    const create = last('project:create');
    expect(create?.name).toBe('Fresh one');
    await emit({ type: 'project:created', requestId: create?.requestId ?? -1, id: 'p9' });
    expect(last('openRepo')?.projectId).toBe('p9');
  });

  it('Esc in the New space input reverts to the row; the menu and dialog stay (review N6)', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-chip--none'));
    await click(q('.ns-projects__new'));
    const input = q<HTMLInputElement>('input[aria-label="Space name"]');
    await type(input, 'Half typed');
    await key(input, 'Escape');
    expect(q('input[aria-label="Space name"]')).toBeNull();
    expect(q('.ns-projects')).not.toBeNull();
    expect(document.activeElement).toBe(q('.ns-projects__new'));
    expect(q('.ns-chip--pending')).toBeNull();
    expect(q('.modal.ns')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await click(q('.ns-projects__new'));
    expect(q<HTMLInputElement>('input[aria-label="Space name"]')?.value).toBe('');
  });

  it('a failed project:create marks the chip and posts no openRepo', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-chip--none'));
    await click(q('.ns-projects__new'));
    const input = q<HTMLInputElement>('input[aria-label="Space name"]');
    await type(input, 'Fresh');
    await key(input, 'Enter');
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    const create = last('project:create');
    await emit({
      type: 'project:opResult',
      requestId: create?.requestId ?? -1,
      ok: false,
      reason: 'store-unavailable',
    });
    expect(q('.ns-chip__error')?.textContent).toBe("Couldn't create space");
    expect(postedOf('openRepo')).toHaveLength(0);
  });

  it("openRepo:result error keeps the dialog open with Couldn't start session: home folder not found", async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    const req = last('openRepo');
    await emit({
      type: 'openRepo:result',
      requestId: req?.requestId ?? -1,
      droppedRoots: [],
      error: 'home-missing',
    });
    expect(onStarted).not.toHaveBeenCalled();
    expect(q('.ns__error')?.textContent).toBe("Couldn't start session: home folder not found");
    expect(startBtn().disabled).toBe(false);
  });

  it('openRepo service-unavailable shows the shared banner retry message', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    const req = last('openRepo');
    await emit({
      type: 'openRepo:result',
      requestId: req?.requestId ?? -1,
      droppedRoots: [],
      error: 'server-unavailable',
    });
    expect(q('.ns__error')?.textContent).toBe(
      "Couldn't start session: Conduit's background service isn't running — Retry from the banner.",
    );
  });

  it('shows the branch when the host folder probe takes more than five seconds', async () => {
    vi.useFakeTimers();
    try {
      await render({ home: '/w/a' });
      const request = last('folder:probe');
      expect(request?.paths).toEqual(['/w/a']);
      await act(async () => vi.advanceTimersByTime(5406));
      await emit({
        type: 'folder:probeResult',
        requestId: request?.requestId ?? -1,
        results: [{ path: '/w/a', exists: true, branch: 'main' }],
      });
      expect(q('.ns-folder--home .ns-folder__branch')?.textContent).toBe(' · main');
    } finally {
      vi.useRealTimers();
    }
  });

  it('unsubscribes an outstanding folder probe when the dialog unmounts', async () => {
    await render({ home: '/w/a' });
    await answerPreview();
    await answerBriefPreview();
    expect(h.listeners.size).toBe(1);
    await act(async () => root?.unmount());
    root = null;
    expect(h.listeners.size).toBe(0);
  });

  it('reprobes an unreadable branch on the next folder edit', async () => {
    await render({ home: '/w/a' });
    const request = last('folder:probe');
    if (!request) throw new Error('no probe request');
    await emit({
      type: 'folder:probeResult',
      requestId: request.requestId,
      results: [{ path: '/w/a', exists: true, branchUnreadable: true }],
    });
    await click(q('.ns-folders__add'));
    await click(qa('.ns-addmenu [role="menuitem"]').find((item) => item.textContent === 'Browse…'));
    const pick = last('folder:pick');
    await emit({ type: 'folder:picked', requestId: pick?.requestId ?? -1, path: '/w/new' });
    expect(last('folder:probe')?.paths).toEqual(['/w/a', '/w/new']);
  });

  it('shows a failed folder probe without a service-down banner', async () => {
    await render({ home: '/w/a' });
    const request = last('folder:probe');
    if (!request) throw new Error('no probe request');
    await emit({
      type: 'folder:probeResult',
      requestId: request.requestId,
      results: [],
      error: 'probe-failed',
    });
    expect(q('.ns-folder--home .ns-folder__probe-error')?.textContent).toBe("Couldn't read folder");
    expect(q('.ns__error')).toBeNull();
  });

  it('shows an unreadable branch without marking its folder missing', async () => {
    await render({ home: '/w/a' });
    const request = last('folder:probe');
    if (!request) throw new Error('no probe request');
    await emit({
      type: 'folder:probeResult',
      requestId: request.requestId,
      results: [{ path: '/w/a', exists: true, branchUnreadable: true }],
    });
    expect(q('.ns-folder--home')?.getAttribute('data-exists')).toBe('true');
    expect(q('.ns-folder--home .ns-folder__probe-error')?.textContent).toBe("Couldn't read branch");
  });

  it('folder probe service-unavailable shows the shared banner retry message', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    const req = last('folder:probe');
    if (!req) throw new Error('no probe request');
    await emit({
      type: 'folder:probeResult',
      requestId: req.requestId,
      results: [],
      error: 'server-unavailable',
    });
    expect(q('.ns__error')?.textContent).toBe(
      "Conduit's background service isn't running — Retry from the banner.",
    );
    expect(q('.ns-folder--home .ns-folder__probe-error')?.textContent).toBe("Couldn't read folder");
  });

  it('stale preview reply ignored', async () => {
    await render({ home: '/w/a', roots: ['/w/b'], agentId: 'cli:claude' });
    const first = last('launch:preview');
    await answerProbes();
    await answerBriefPreview();
    await click(q('button[aria-label="Make b home"]'));
    const second = last('launch:preview');
    expect(second?.requestId).not.toBe(first?.requestId);
    await emit({
      type: 'launch:previewResult',
      requestId: second?.requestId ?? -1,
      cwd: '/w/b',
      display: 'claude --add-dir /w/a',
      skippedAddDirRoots: [],
    });
    await emit({
      type: 'launch:previewResult',
      requestId: first?.requestId ?? -1,
      cwd: '/w/a',
      display: 'claude --add-dir /w/b',
      skippedAddDirRoots: [],
    });
    expect(q('.ns-preview')?.textContent).toBe('/w/b> claude --add-dir /w/a');
    expect(q('.ns-preview .ns-preview__flag')?.textContent).toBe('--add-dir');
  });

  it('Make home changes the preview request home', async () => {
    await render({ home: '/w/a', roots: ['/w/b', '/w/c'], agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await click(q('button[aria-label="Make b home"]'));
    expect(last('launch:preview')).toMatchObject({ home: '/w/b', roots: ['/w/a', '/w/c'] });
    expect(names()).toEqual(['b', 'a', 'c']);
    expect(q('.ns-folder--home .ns-folder__name')?.textContent).toBe('b');
  });

  it('Browse… posts folder:pick and a picked folder is added and probed', async () => {
    await render({ home: '/w/a' });
    await click(q('.ns-folders__add'));
    const browse = qa('.ns-addmenu [role="menuitem"]').find((b) => b.textContent === 'Browse…');
    await click(browse);
    const pick = last('folder:pick');
    await emit({ type: 'folder:picked', requestId: pick?.requestId ?? -1, path: '/w/new' });
    expect(names()).toEqual(['a', 'new']);
    expect(last('folder:probe')?.paths).toEqual(['/w/new']);
    expect(q('.ns__live')?.textContent).toBe('Added new');
  });

  it('the Add folder menu lists recents not already listed, else No recent folders', async () => {
    const repos = [
      { path: '/w/a', name: 'a', lastOpened: 3 },
      { path: '/w/r1', name: 'r1', lastOpened: 2 },
    ];
    await render({ home: '/w/a' }, ctx({ repos }));
    await click(q('.ns-folders__add'));
    expect(qa('.ns-addmenu__name').map((n) => n.textContent)).toEqual(['r1']);
    await click(qa('.ns-addmenu__item')[0]);
    expect(names()).toEqual(['a', 'r1']);
    await click(q('.ns-folders__add'));
    expect(q('.ns-addmenu__empty')?.textContent).toBe('No recent folders');
  });

  it('a project deleted while open falls back to standalone', async () => {
    await render({ home: '/w/a', projectId: 'p1' });
    expect(q('.ns-chip__body')?.textContent).toBe('in RMB pipeline');
    await rerender({ home: '/w/a', projectId: 'p1' }, ctx({ projects: [] }));
    expect(q('.ns-chip--none')).not.toBeNull();
  });

  it('the board card subtitle names the card', async () => {
    await render({ home: '/w/a', cardId: 'c1', cardTitle: 'Move RMB to CI' });
    expect(q('.ns .modal__sub')?.textContent).toBe('Start a session for "Move RMB to CI"');
  });
});

type BriefReply = Extract<HostToWebview, { type: 'brief:agentPreviewed' }>;
async function answerBriefPreview(extra: Partial<BriefReply> = {}, requestId?: number) {
  const req = last('brief:agentPreview');
  if (!req) throw new Error('no brief preview request');
  await emit({
    type: 'brief:agentPreviewed',
    requestId: requestId ?? req.requestId,
    supported: true,
    has: false,
    ...extra,
  });
}
const briefRadios = () => qa('.ns-brief [role="radio"]');

describe('NewSessionModal role brief', () => {
  it('opening posts brief:agentPreview for the selected launcher; no section until supported', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    expect(last('brief:agentPreview')).toMatchObject({ agentId: 'cli:claude' });
    expect(q('.ns-brief')).toBeNull();
    await answerBriefPreview();
    expect(briefRadios().map((r) => r.textContent)).toEqual(['None', 'Text', 'File']);
  });

  it('picking another launcher re-posts the preview and hides the section until it answers', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerBriefPreview();
    await click(qa('.ns-launch .ns-pill').find((p) => p.textContent === 'codex'));
    expect(last('brief:agentPreview')).toMatchObject({ agentId: 'cli:codex' });
    expect(q('.ns-brief')).toBeNull();
  });

  it('a stale brief:agentPreviewed from a superseded launcher is ignored', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    const first = last('brief:agentPreview')?.requestId ?? -1;
    await click(qa('.ns-launch .ns-pill').find((p) => p.textContent === 'codex'));
    await answerBriefPreview({ has: true }, first);
    expect(q('.ns-brief')).toBeNull();
    await answerBriefPreview({ has: true, firstLine: 'You review' });
    expect(briefRadios().map((r) => r.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);
    expect(q('.ns-brief')?.textContent).toContain('You review');
  });

  it('launch:preview carries brief:true iff the mode is not None', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerBriefPreview();
    expect(last('launch:preview')?.brief).toBeUndefined();
    await click(briefRadios()[1]);
    expect(last('launch:preview')?.brief).toBe(true);
    await click(briefRadios()[0]);
    expect(last('launch:preview')?.brief).toBeUndefined();
  });

  it('Start posts openRepo with the brief; an unsupported launcher posts none', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview({ has: true });
    await answerPreview();
    await click(startBtn());
    expect(last('openRepo')?.brief).toEqual({ kind: 'agent' });
  });

  it('Start waits for brief:agentPreviewed, so an unseen agent brief is never sent', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerPreview();
    expect(startBtn().disabled).toBe(true);
    expect(q('.ns__reason')?.textContent).toBe(BRIEF_STR.checking);
    await answerBriefPreview({ has: true });
    await answerPreview();
    expect(startBtn().disabled).toBe(false);
  });

  it('no brief reply in time shows an error, leaves only None, and starts with an explicit None', async () => {
    vi.useFakeTimers();
    try {
      await render({ home: '/w/a', agentId: 'cli:claude' });
      await answerProbes();
      await answerPreview();
      expect(startBtn().disabled).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      expect(briefRadios().map((r) => r.textContent)).toEqual(['None']);
      expect(q('.ns-brief__error')?.textContent).toBe(BRIEF_STR.previewFailed);
      expect(q('.ns__live')?.textContent).toContain(BRIEF_STR.previewFailed);
      expect(startBtn().disabled).toBe(false);
      await click(startBtn());
      expect(last('openRepo')?.brief).toEqual({ kind: 'none' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unsupported launcher omits brief', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview({ supported: false });
    await answerPreview();
    await click(startBtn());
    expect(last('openRepo')).not.toHaveProperty('brief');
  });

  it('openRepo:result brief-too-large shows the brief copy', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview();
    await click(startBtn());
    await emit({
      type: 'openRepo:result',
      requestId: last('openRepo')?.requestId ?? -1,
      droppedRoots: [],
      error: 'brief-too-large',
    });
    expect(q('.ns__error')?.textContent).toContain(BRIEF_STR.errors['brief-too-large']);
  });

  it('briefBlocked in the preview disables Start with the reason, unless the mode is None', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerProbes();
    await answerBriefPreview();
    await answerPreview({ briefBlocked: '%' });
    expect(startBtn().disabled).toBe(false);
    await click(briefRadios()[1]);
    await answerPreview({ briefBlocked: '%' });
    expect(startBtn().disabled).toBe(true);
    expect(q('.ns__reason')?.textContent).toBe(BRIEF_STR.blocked('%'));
  });

  it('file mode probes the path after a 250 ms debounce, latest wins, and Start waits for it', async () => {
    vi.useFakeTimers();
    try {
      await render({ home: '/w/a', agentId: 'cli:claude' });
      await answerProbes();
      await answerBriefPreview();
      await answerPreview();
      await click(briefRadios()[2]);
      const input = q<HTMLInputElement>('.ns-brief input');
      await type(input, '/b/one.md');
      await type(input, '/b/two.md');
      expect(postedOf('brief:probe')).toHaveLength(0);
      await act(async () => {
        vi.advanceTimersByTime(250);
      });
      expect(postedOf('brief:probe').map((m) => m.path)).toEqual(['/b/two.md']);
      expect(startBtn().disabled).toBe(true);
      await emit({
        type: 'brief:probed',
        requestId: last('brief:probe')?.requestId ?? -1,
        ok: true,
        bytes: 2048,
      });
      expect(q('.ns-brief__status')?.textContent).toBe('2 / 64 KiB');
      await answerPreview();
      expect(startBtn().disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('file probe results', () => {
    async function typePath(path: string) {
      await type(q<HTMLInputElement>('.ns-brief input'), path);
      await act(async () => {
        vi.advanceTimersByTime(250);
      });
    }
    async function fileMode() {
      await render({ home: '/w/a', agentId: 'cli:claude' });
      await answerProbes();
      await answerBriefPreview();
      await answerPreview();
      await click(briefRadios()[2]);
    }
    const probeReply = (i: number, r: { ok: boolean; bytes?: number; error?: BriefError }) =>
      emit({ type: 'brief:probed', requestId: postedOf('brief:probe')[i].requestId, ...r });

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('AC12: a probe reply for a superseded path is ignored', async () => {
      await fileMode();
      await typePath('/b/one.md');
      await typePath('/b/two.md');
      expect(postedOf('brief:probe')).toHaveLength(2);
      await probeReply(1, { ok: true, bytes: 2048 });
      await probeReply(0, { ok: false, error: 'brief-invalid' });
      expect(q('.ns-brief__status')?.textContent).toBe('2 / 64 KiB');
      expect(q('.ns-brief__error')).toBeNull();
      await answerPreview();
      expect(startBtn().disabled).toBe(false);
    });

    it.each([
      ['unreadable', 'brief-unreadable' as const],
      ['over the cap', 'brief-too-large' as const],
    ])(
      'AC12: a %s probe disables Start with the reason, announced in the live region',
      async (_n, error) => {
        await fileMode();
        await typePath('/b/one.md');
        await probeReply(0, { ok: false, error });
        await answerPreview();
        expect(startBtn().disabled).toBe(true);
        expect(q('.ns__reason')?.textContent).toBe(BRIEF_STR.errors[error]);
        expect(q('.ns__live')?.textContent).toContain(BRIEF_STR.errors[error]);
        const input = q('.ns-brief input');
        expect(input?.getAttribute('aria-describedby')).toContain(q('.ns-brief__error')?.id ?? '?');
      },
    );

    it('an ok probe is announced and described by the status line', async () => {
      await fileMode();
      await typePath('/b/one.md');
      await probeReply(0, { ok: true, bytes: 2048 });
      expect(q('.ns__live')?.textContent).toContain('2 / 64 KiB');
      expect(q('.ns-brief input')?.getAttribute('aria-describedby')).toBe(
        q('.ns-brief__status')?.id,
      );
    });
  });

  it('Browse posts file:pick and a picked path fills the input', async () => {
    await render({ home: '/w/a', agentId: 'cli:claude' });
    await answerBriefPreview();
    await click(briefRadios()[2]);
    await click(q(`.ns-brief button[aria-label="${BRIEF_STR.browseName}"]`));
    expect(last('file:pick')).toMatchObject({ title: BRIEF_STR.browseName });
    await emit({
      type: 'file:picked',
      requestId: last('file:pick')?.requestId ?? -1,
      path: '/b/role.md',
    });
    expect(q<HTMLInputElement>('.ns-brief input')?.value).toBe('/b/role.md');
  });
});

it('shows an OS-open placement refusal as a prompt and restores Start focus on cancel', async () => {
  const prefill = { home: '/work', projectId: 'p1', agentId: 'shell:pwsh' };
  await render(prefill, ctx(), {
    id: 1,
    prefill,
    matching: [],
    other: [],
    selectedSessionId: null,
    window: 'this',
    targetPaths: ['/work/file'],
    placementRefusal: {
      reason: 'needs_confirmation',
      gains: [{ linkId: 'sam', name: 'Sam' }],
      rules: [],
    },
  });
  await answerProbes();
  await answerPreview();
  await answerBriefPreview();
  const prompt = document.querySelector('[role="alertdialog"]');
  expect(prompt?.textContent).toContain('Sam will be able to message it.');
  const cancel = [...(prompt?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === 'Cancel',
  );
  await click(cancel);
  await vi.waitFor(() => expect(document.activeElement).toBe(startBtn()));
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.querySelector('[aria-label="Space: RMB pipeline"]')).not.toBeNull();
});

it('retries a refused start with the guest and rule ids the user confirmed', async () => {
  await render({ home: '/work', projectId: 'p1', agentId: 'shell:pwsh' });
  await answerProbes();
  await answerPreview();
  await answerBriefPreview();
  await click(startBtn());
  const first = last('openRepo');
  expect(first?.confirm).toEqual({ guests: [], rules: [] });
  await emit({
    type: 'openRepo:result',
    requestId: first?.requestId ?? -1,
    droppedRoots: [],
    refusal: {
      reason: 'needs_confirmation',
      gains: [{ linkId: 'guest-17', name: 'Sam' }],
      rules: [{ key: 'close-scope-11', tool: 'close_session', effect: 'allow_starts' }],
    },
  });
  expect(postedOf('openRepo')).toHaveLength(1);
  const prompt = q('[role="alertdialog"]');
  const confirm = [...(prompt?.querySelectorAll('button') ?? [])].find(
    (button) => button.textContent === 'Start session',
  );
  await click(confirm);
  expect(postedOf('openRepo')).toHaveLength(2);
  expect(last('openRepo')).toMatchObject({
    path: '/work',
    projectId: 'p1',
    confirm: { guests: ['guest-17'], rules: ['close-scope-11'] },
  });
});

it('uses the remote agent catalogue, reads a chosen role file locally, and keeps the form on a missing folder', async () => {
  vi.useFakeTimers();
  const remote: NonNullable<NewSessionModalProps['remote']> = {
    machines: [
      { id: 'studio', name: 'Studio', agents: [{ id: 'remote-cli', label: 'Remote CLI' }] },
    ],
    list: vi.fn(),
    onStarted: vi.fn(),
    startOn: vi.fn<NonNullable<NewSessionModalProps['remote']>['startOn']>(async () => ({
      ok: false,
      error: 'folder_missing',
      message: 'That folder is unavailable.',
    })),
  };
  try {
    await render(
      { machineId: 'studio', home: '/work', agentId: 'remote-cli' },
      ctx(),
      undefined,
      remote,
    );
    expect(q('[aria-label="Remote agent"]')?.textContent).toContain('Remote CLI');
    expect(postedOf('folder:probe')).toEqual([]);
    await type(q('input[placeholder="Optional"]'), 'Linked work');
    await click(q('[data-mode="file"]'));
    await type(q('.ns-brief input'), '/local/role.md');
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    await emit({
      type: 'brief:probed',
      requestId: last('brief:probe')?.requestId ?? -1,
      ok: true,
      bytes: 4,
    });
    await click(startBtn());
    expect(last('brief:probe')).toMatchObject({ includeText: true, path: '/local/role.md' });
    await emit({
      type: 'brief:probed',
      requestId: last('brief:probe')?.requestId ?? -1,
      ok: true,
      bytes: 4,
      text: 'role',
    });
    expect(remote.startOn).toHaveBeenCalledWith(
      'studio',
      expect.objectContaining({
        name: 'Linked work',
        folder: '/work',
        brief: { kind: 'text', text: 'role' },
      }),
    );
    expect(q('.ns-folders-frame [role="alert"]')?.textContent).toBe('That folder is unavailable.');
    expect(q<HTMLInputElement>('input[placeholder="Optional"]')?.value).toBe('Linked work');
    expect(q<HTMLInputElement>('.ns-brief input')?.value).toBe('/local/role.md');
  } finally {
    vi.useRealTimers();
  }
});

it('leaves a possible remote launch on its machine without a retry button', async () => {
  await render({ machineId: 'studio', home: '/work', agentId: 'remote-cli' }, ctx(), undefined, {
    machines: [
      { id: 'studio', name: 'Studio', agents: [{ id: 'remote-cli', label: 'Remote CLI' }] },
    ],
    list: vi.fn(),
    onStarted: vi.fn(),
    startOn: vi.fn<NonNullable<NewSessionModalProps['remote']>['startOn']>(async () => ({
      ok: false,
      error: 'launch_unconfirmed',
      message: 'Unknown',
    })),
  });
  await click(startBtn());
  expect(q('.ns__error')?.textContent).toBe(
    'Remote CLI may have started on Studio. Check its row.',
  );
  expect(startBtn().disabled).toBe(true);
  expect(qa('.ns__foot button').some((button) => button.textContent === 'Try again')).toBe(false);
});
