// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AttachmentRecord } from '../../workspace/conduit-mcp/types';
import type { McpAttachmentPayload, McpSendResult } from '../../workspace/conduit-mcp/ui-types';
import { AttachmentViewModal } from '../components/attachment-view-modal';
import { forgetComposeDrafts } from './compose-drafts';
import { MessageCompose } from './message-compose';
import * as personMessage from './person-message';
import type { ConduitMcpApi } from './use-conduit-mcp';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The kind dropdown's menu is a Popover, which measures itself; jsdom has no ResizeObserver.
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

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  forgetComposeDrafts();
});

function fakeApi(o: Partial<ConduitMcpApi> = {}): ConduitMcpApi {
  return {
    state: null,
    getThread: vi.fn(async () => null),
    send: vi.fn(
      async (): Promise<McpSendResult> => ({
        ok: true,
        value: { message_id: 'm1', thread_id: 't1', recipients: [] },
      }),
    ),
    getAttachment: vi.fn(async () => null),
    markRead: vi.fn(),
    allowMore: vi.fn(),
    pause: vi.fn(),
    retry: vi.fn(),
    grantLifecycle: async () => null,
    getOwnerPermissions: async () => null,
    getActivity: async () => null,
    getActivityRow: async () => null,
    previewPolicy: async () => null,
    replayPolicy: async () => null,
    linkCodexThread: async () => ({ status: 'unavailable' as const }),
    codexPostureQuery: async () => ({ status: 'unavailable' as const }),
    revokeGrant: async () => true,
    allowOnce: async () => true,
    reviewLocalPolicy: async () => null,
    acknowledgeMigration: async () => ({ ok: true as const }),
    saveAssignment: async () => ({ ok: true as const }),
    saveProfile: async () => ({ ok: true as const }),
    deleteProfile: async () => ({ ok: true as const }),
    retryPolicy: async () => ({ ok: true as const }),
    answerPermission: vi.fn(async () => ({ ok: true as const })),
    answerRequest: vi.fn(async () => ({
      ok: false as const,
      reason: 'not_found' as const,
      message: '',
      request: null,
    })),
    ...o,
  };
}

async function render(el: ReturnType<typeof createElement>) {
  host = document.createElement('div');
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  await act(async () => {
    r.render(el);
  });
}

const TARGETS = [
  { handle: 'claude-1', label: 'api fix', group: 'This computer' },
  { handle: 'codex-2', label: 'web', group: 'This computer' },
];

function q<T extends Element>(sel: string): T {
  const el = document.body.querySelector<T>(sel);
  if (!el) throw new Error(`no ${sel}`);
  return el;
}

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function typeInto(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }),
    );
  });
}

function recipient(handle: string): HTMLInputElement {
  const label = [...document.body.querySelectorAll('.mcpmsg-compose__recipient')].find((l) =>
    l.textContent?.includes(TARGETS.find((target) => target.handle === handle)?.label ?? handle),
  );
  const box = label?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!box) throw new Error(`no recipient ${handle}`);
  return box;
}

async function chooseKind(label: string) {
  await click(q('.selectfield'));
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!item) throw new Error(`no kind ${label}`);
  await click(item);
}

describe('MessageCompose', () => {
  it('Ctrl+Enter sends with selected recipients, priority, kind', async () => {
    const api = fakeApi();
    const onDone = vi.fn();
    await render(createElement(MessageCompose, { api, targets: TARGETS, replyTo: null, onDone }));
    expect(q('button[type="submit"]').getAttribute('title')).toMatch(/Enter/);
    expect(q('button[title="Esc"]').textContent).toBe('Cancel');
    expect(q('form').textContent).not.toContain('to send');
    await click(recipient('codex-2'));
    await click(q('[role="radio"][aria-label="Urgent"]'));
    await chooseKind('Request');
    const body = q<HTMLTextAreaElement>('textarea');
    await typeInto(body, 'x');
    await key(body, 'Enter', { ctrlKey: true });
    expect(api.send).toHaveBeenCalledTimes(1);
    const req = vi.mocked(api.send).mock.calls[0][0];
    expect(req).toEqual({ to: ['codex-2'], priority: 'urgent', kind: 'request', body: 'x' });
    expect('attachments' in req).toBe(false);
    expect(onDone).toHaveBeenCalled();
  });

  it('finds a remote recipient by machine and keeps dropped files after a refusal', async () => {
    const onDone = vi.fn();
    const send = vi
      .spyOn(personMessage, 'sendPersonMessage')
      .mockResolvedValue({ ok: false, error: 'no_access', message: 'Control access is required.' });
    try {
      const remote = {
        handle: 'remote@computer-b',
        group: '',
        label: 'Remote agent',
        machineName: 'Tower',
        personTarget: { machine: 'computer-b', session: 'remote' },
      };
      await render(
        createElement(MessageCompose, {
          api: fakeApi(),
          targets: [...TARGETS, remote],
          replyTo: null,
          onDone,
        }),
      );
      await typeInto(q<HTMLInputElement>('[type="search"]'), 'tower');
      expect(document.querySelectorAll('.mcpmsg-compose__recipient')).toHaveLength(1);
      await click(q('.mcpmsg-compose__recipient input'));
      const file = new File(['present'], 'note.txt');
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
      await act(async () => {
        q('form').dispatchEvent(event);
      });
      const body = q<HTMLTextAreaElement>('textarea');
      await typeInto(body, 'Keep this draft');
      await key(body, 'Enter', { ctrlKey: true });
      expect(send).toHaveBeenCalledExactlyOnceWith(
        remote.personTarget,
        expect.objectContaining({ text: 'Keep this draft' }),
        [expect.objectContaining({ file })],
        expect.any(Number),
      );
      expect(body.value).toBe('Keep this draft');
      expect(q('[aria-label="Attached files"]').textContent).toContain('note.txt');
      expect(q('[role="alert"]').textContent).toContain('Remote agent');
      expect(onDone).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

  it('lets pasted text through when the clipboard also carries an image', async () => {
    const to = {
      handle: 'agent@tower',
      label: 'Agent',
      group: '',
      personTarget: { machine: 'tower', session: 'agent' },
    };
    await render(
      createElement(MessageCompose, {
        api: fakeApi(),
        targets: [to],
        replyTo: null,
        onDone: vi.fn(),
      }),
    );
    const picture = new File(['image'], 'image.png');
    async function paste(types: string[]) {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { files: [picture], types } });
      await act(async () => {
        q('textarea').dispatchEvent(event);
      });
      return event.defaultPrevented;
    }
    expect(await paste(['Files', 'text/plain'])).toBe(false);
    expect(document.querySelector('[aria-label="Attached files"]')).toBeNull();
    expect(await paste(['Files'])).toBe(true);
    expect(q('[aria-label="Attached files"]').textContent).toContain('image.png');
  });

  it('restores each draft’s text, recipients and files after unmounting', async () => {
    const to = {
      handle: 'agent@tower',
      label: 'Agent',
      group: '',
      personTarget: { machine: 'tower', session: 'agent' },
    };
    const props = { api: fakeApi(), targets: [to], replyTo: null, onDone: vi.fn() };
    await render(createElement(MessageCompose, props));
    await click(q('.mcpmsg-compose__recipient input'));
    const file = new File(['note'], 'note.txt');
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
    await act(async () => {
      q('form').dispatchEvent(drop);
    });
    await typeInto(q('textarea'), 'Still here');
    await act(async () => {
      root?.render(null);
    });
    await act(async () => {
      root?.render(
        createElement(MessageCompose, {
          ...props,
          replyTo: { threadId: 'another-thread', to: [] },
        }),
      );
    });
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('');
    expect(document.querySelector('[aria-label="Attached files"]')).toBeNull();
    await typeInto(q('textarea'), 'Reply draft');
    await act(async () => {
      root?.render(null);
    });
    await act(async () => {
      root?.render(createElement(MessageCompose, props));
    });
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('Still here');
    expect(q<HTMLInputElement>('.mcpmsg-compose__recipient input').checked).toBe(true);
    expect(q('[aria-label="Attached files"]').textContent).toContain('note.txt');
    await act(async () => {
      root?.render(null);
    });
    await act(async () => {
      root?.render(
        createElement(MessageCompose, {
          ...props,
          replyTo: { threadId: 'another-thread', to: [] },
        }),
      );
    });
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('Reply draft');
  });

  it('Esc cancels', async () => {
    const api = fakeApi();
    const onDone = vi.fn();
    await render(createElement(MessageCompose, { api, targets: TARGETS, replyTo: null, onDone }));
    await key(q('textarea'), 'Escape');
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(api.send).not.toHaveBeenCalled();
  });

  it('keeps a new draft under its own agent', async () => {
    const props = { api: fakeApi(), targets: TARGETS, replyTo: null, onDone: vi.fn() };
    await render(createElement(MessageCompose, { ...props, draftAgent: 'claude-1' }));
    await typeInto(q('textarea'), 'Claude draft');
    await act(async () => root?.render(null));

    await act(async () =>
      root?.render(createElement(MessageCompose, { ...props, draftAgent: 'codex-2' })),
    );
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('');
    await typeInto(q('textarea'), 'Codex draft');
    await act(async () => root?.render(null));

    await act(async () =>
      root?.render(createElement(MessageCompose, { ...props, draftAgent: 'claude-1' })),
    );
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('Claude draft');
  });

  it('a late send completion cannot navigate a new composer or erase a newer reply draft', async () => {
    const late = Promise.withResolvers<McpSendResult>();
    const api = fakeApi({ send: vi.fn(async () => late.promise) });
    const onDone = vi.fn();
    const props = {
      api,
      targets: TARGETS,
      replyTo: { threadId: 'first', to: ['claude-1'] },
      onDone,
    };
    await render(createElement(MessageCompose, props));
    await typeInto(q('textarea'), 'First reply');
    await key(q('textarea'), 'Enter', { ctrlKey: true });
    expect(api.send).toHaveBeenCalledOnce();
    await act(async () => root?.render(null));

    await act(async () => root?.render(createElement(MessageCompose, props)));
    await typeInto(q('textarea'), 'Unsent follow-up');
    await act(async () => root?.render(null));
    await act(async () =>
      root?.render(
        createElement(MessageCompose, {
          ...props,
          replyTo: { threadId: 'second', to: ['codex-2'] },
        }),
      ),
    );
    await typeInto(q('textarea'), 'For the second conversation');
    await act(async () => {
      late.resolve({ ok: true, value: { message_id: 'sent', thread_id: 'first', recipients: [] } });
    });
    expect(onDone).not.toHaveBeenCalled();
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('For the second conversation');
    await act(async () => root?.render(null));
    await act(async () => root?.render(createElement(MessageCompose, props)));
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('Unsent follow-up');
  });

  it('failure lists per-recipient reasons and keeps the draft', async () => {
    const api = fakeApi({
      send: vi.fn(
        async (): Promise<McpSendResult> => ({
          ok: true,
          value: {
            message_id: 'm1',
            thread_id: 't1',
            recipients: [
              { handle: 'claude-1', status: 'queued' },
              { handle: 'codex-2', status: 'refused', reason: 'unknown_session' },
            ],
          },
        }),
      ),
    });
    const onDone = vi.fn();
    await render(createElement(MessageCompose, { api, targets: TARGETS, replyTo: null, onDone }));
    await click(recipient('claude-1'));
    await click(recipient('codex-2'));
    await typeInto(q<HTMLTextAreaElement>('textarea'), 'hello');
    await key(q('textarea'), 'Enter', { ctrlKey: true });
    const alert = q('[role="alert"]');
    expect(alert.textContent).toContain('codex-2: no session by that name');
    expect(alert.textContent).not.toContain('claude-1');
    expect(onDone).not.toHaveBeenCalled();
    expect(q<HTMLTextAreaElement>('textarea').value).toBe('hello');
  });

  it('after a partial refusal, Send again goes only to the refused, in the same thread', async () => {
    const send = vi.fn(
      async (): Promise<McpSendResult> => ({
        ok: true,
        value: {
          message_id: 'm1',
          thread_id: 't1',
          recipients: [
            { handle: 'claude-1', status: 'queued' },
            { handle: 'codex-2', status: 'refused', reason: 'rate_limited' },
          ],
        },
      }),
    );
    const api = fakeApi({ send });
    await render(
      createElement(MessageCompose, { api, targets: TARGETS, replyTo: null, onDone: vi.fn() }),
    );
    await click(recipient('claude-1'));
    await click(recipient('codex-2'));
    await typeInto(q<HTMLInputElement>('input:not([type])'), 'Status');
    await typeInto(q<HTMLTextAreaElement>('textarea'), 'hello');
    await key(q('textarea'), 'Enter', { ctrlKey: true });
    expect(recipient('claude-1').checked).toBe(false);
    expect(recipient('codex-2').checked).toBe(true);
    await key(q('textarea'), 'Enter', { ctrlKey: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.send).mock.calls[1][0]).toEqual({
      to: ['codex-2'],
      body: 'hello',
      priority: 'normal',
      kind: 'inform',
      threadId: 't1',
    });
  });

  it('a new compose focuses the first recipient; with none, the subject', async () => {
    await render(
      createElement(MessageCompose, {
        api: fakeApi(),
        targets: TARGETS,
        replyTo: null,
        onDone: vi.fn(),
      }),
    );
    expect(document.activeElement).toBe(recipient('claude-1'));
    await act(async () => root?.unmount());
    root = null;
    await render(
      createElement(MessageCompose, {
        api: fakeApi(),
        targets: [],
        replyTo: null,
        onDone: vi.fn(),
      }),
    );
    expect(document.activeElement).toBe(q('input:not([type])'));
  });

  it('a reply focuses the body', async () => {
    await render(
      createElement(MessageCompose, {
        api: fakeApi(),
        targets: TARGETS,
        replyTo: { threadId: 't9', to: ['claude-1'] },
        onDone: vi.fn(),
      }),
    );
    expect(document.activeElement).toBe(q('textarea'));
  });

  it('priority is a radiogroup with labelled options', async () => {
    await render(
      createElement(MessageCompose, {
        api: fakeApi(),
        targets: TARGETS,
        replyTo: null,
        onDone: vi.fn(),
      }),
    );
    const group = q('[role="radiogroup"]');
    expect(group.getAttribute('aria-label')).toBe('Priority');
    const labels = [...group.querySelectorAll('[role="radio"]')].map((r) =>
      r.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['FYI', 'Normal', 'Urgent']);
    expect(q('[role="radio"][aria-checked="true"]').getAttribute('aria-label')).toBe('Normal');
  });

  it('reply prefills thread and recipients, without you', async () => {
    const api = fakeApi();
    await render(
      createElement(MessageCompose, {
        api,
        targets: TARGETS,
        replyTo: { threadId: 't9', to: ['claude-1', 'you'] },
        onDone: vi.fn(),
      }),
    );
    expect(recipient('claude-1').checked).toBe(true);
    expect(recipient('codex-2').checked).toBe(false);
    expect(document.body.querySelector('input:not([type])')).toBeNull();
    await typeInto(q<HTMLTextAreaElement>('textarea'), 'on it');
    await key(q('textarea'), 'Enter', { ctrlKey: true });
    expect(vi.mocked(api.send).mock.calls[0][0]).toEqual({
      to: ['claude-1'],
      body: 'on it',
      priority: 'normal',
      kind: 'inform',
      threadId: 't9',
    });
  });
});

describe('AttachmentViewModal', () => {
  const rec = (mime: string, name = 'f'): AttachmentRecord => ({
    attachmentId: 'a1',
    name,
    mime,
    bytes: 5,
    sha256: 'x',
  });
  const payload = (mime: string, text: string): McpAttachmentPayload => ({
    guest: false,
    name: 'f',
    mime,
    bytes: text.length,
    base64: btoa(text),
  });
  const open = async (mime: string, text: string) => {
    const api = fakeApi({ getAttachment: vi.fn(async () => payload(mime, text)) });
    await render(
      createElement(AttachmentViewModal, {
        api,
        messageId: 'm1',
        attachment: rec(mime, 'notes.txt'),
        onClose: vi.fn(),
      }),
    );
    await act(async () => {});
    return api;
  };

  it('renders text in a pre', async () => {
    const api = await open('text/plain', 'hello');
    expect(api.getAttachment).toHaveBeenCalledWith('m1', 'a1');
    expect(q('pre').textContent).toBe('hello');
    expect(q('[role="dialog"]').getAttribute('aria-modal')).toBe('true');
  });

  it('renders an image as an img with a data URL', async () => {
    await open('image/png', 'PNG');
    const img = q<HTMLImageElement>('img');
    expect(img.getAttribute('src')).toBe(`data:image/png;base64,${btoa('PNG')}`);
    expect(document.body.querySelector('pre')).toBeNull();
  });

  it('shows metadata only for an unsupported type', async () => {
    await open('application/octet-stream', 'bin');
    expect(document.body.querySelector('pre')).toBeNull();
    expect(document.body.querySelector('img')).toBeNull();
    expect(q('.mcpmsg-attview__facts').textContent).toContain('application/octet-stream');
    expect(q('.mcpmsg-attview__note').textContent).toBe('This attachment can’t be shown here.');
  });
});
