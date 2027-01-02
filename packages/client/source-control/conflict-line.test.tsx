// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ConfigOp, ConfigReply, ConfigResult } from '../../workspace/contracts/machine-config';
import { ConfigFileEditor } from '../settings/config-file-editor';
import { ConflictLine } from './conflict-line';

it('offers both ways to resolve a conflict and retries an unsaved value', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const apply = vi.fn();
  const use = vi.fn();
  const retry = vi.fn();
  const click = (text: string) =>
    act(async () => {
      [...host.querySelectorAll('button')].find((btn) => btn.textContent === text)?.click();
    });
  try {
    await act(async () =>
      root.render(
        <ConflictLine
          machine="Laptop"
          state={{
            kind: 'stale',
            current: 'Ask me',
            onApplyMine: apply,
            onUseTheirs: use,
          }}
        />,
      ),
    );
    expect(host.textContent).toContain('Changed on Laptop: Ask me');
    await click('Apply mine');
    await click('Use Laptop’s');
    expect(apply).toHaveBeenCalledOnce();
    expect(use).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(
        <ConflictLine
          machine="Laptop"
          state={{
            kind: 'unsaved',
            message: 'Timed out',
            onTryAgain: retry,
          }}
        />,
      ),
    );
    expect(host.textContent).toContain('Not saved. Timed out');
    await click('Try again');
    expect(retry).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(
        <ConflictLine
          machine="Laptop"
          state={{ kind: 'unread', message: 'Timed out', onTryAgain: retry }}
        />,
      ),
    );
    expect(host.querySelector('[role=status]')?.textContent).toBe('Timed out');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('keeps file edits across a stale response and supports using either version', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const file = (rev: string, text: string): ConfigResult => ({
    op: 'file',
    file: 'agents',
    rev,
    text,
  });
  const conflict = (rev: string, text: string): ConfigReply => ({
    ok: false,
    error: 'stale',
    message: 'Changed',
    current: file(rev, text),
  });
  const agents = (label: string) => JSON.stringify([{ id: 'demo', command: 'demo', label }]);
  const config = vi
    .fn<(op: ConfigOp) => Promise<ConfigReply>>()
    .mockResolvedValueOnce({ ok: true, result: file('one', agents('before')) })
    .mockResolvedValueOnce(conflict('two', agents('First server edit')))
    .mockResolvedValueOnce(conflict('three', agents('Second server edit')))
    .mockResolvedValueOnce({ ok: true, result: file('four', agents('my second edit')) });
  const target = {
    machine: { machineId: 'file-laptop', name: 'Laptop', state: 'up' as const },
    state: { kind: 'ready' as const },
    config,
  };
  const click = (text: string) =>
    act(async () => {
      [...host.querySelectorAll('button')].find((button) => button.textContent === text)?.click();
    });
  try {
    await act(async () => root.render(<ConfigFileEditor file="agents" target={target} />));
    const editor = host.querySelector('textarea');
    if (!editor) throw new Error('Expected the agents.json editor');
    const type = (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
          editor,
          text,
        );
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type(agents('my edit'));
    await click('Save');
    expect(host.textContent).toContain('Changed on Laptop');
    expect(editor.value).toBe(agents('my edit'));
    await click('Use Laptop’s');
    expect(editor.value).toBe(agents('First server edit'));
    expect(config).toHaveBeenCalledTimes(2);

    await type(agents('my second edit'));
    await click('Save');
    expect(editor.value).toBe(agents('my second edit'));
    await click('Apply mine');
    expect(config).toHaveBeenLastCalledWith({
      op: 'file.set',
      file: 'agents',
      baseRev: 'three',
      text: agents('my second edit'),
    });
    expect(host.textContent).not.toContain('Changed on Laptop');
    expect(
      host.querySelector<HTMLButtonElement>('.config-file-editor__actions button')?.disabled,
    ).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
