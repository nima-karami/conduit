import type { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import { prepareTerminalPaste } from '../../webview/bridge';
import { pasteIntoTerminal, type TerminalPasteResult } from '../../webview/terminal-paste';

vi.mock('../../webview/bridge', () => ({ prepareTerminalPaste: vi.fn() }));

describe('terminal paste delivery', () => {
  const target = { sessionId: 's1' };
  const clipboard = { kind: 'clipboard' as const };

  it('captures each clipboard immediately while delivering pastes in gesture order', async () => {
    const paste = vi.fn();
    const term = { paste } as unknown as Terminal;
    let complete = (_value: TerminalPasteResult) => {};
    vi.mocked(prepareTerminalPaste)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      )
      .mockResolvedValueOnce({ kind: 'text', text: 'line 1\nline 2' });
    const first = pasteIntoTerminal(term, target, clipboard, 'codex', () => true, vi.fn());
    const second = pasteIntoTerminal(term, target, clipboard, 'codex', () => true, vi.fn());
    expect(prepareTerminalPaste).toHaveBeenCalledTimes(2);
    expect(paste).not.toHaveBeenCalled();
    complete({ kind: 'paths', paths: ['/host/first.png', '/host/second.png'], windows: false });
    await Promise.all([first, second]);
    expect(paste.mock.calls).toEqual([
      ['/host/first.png '],
      ['/host/second.png '],
      ['line 1\nline 2'],
    ]);
  });

  it('discards a result when its terminal becomes inactive', async () => {
    const paste = vi.fn();
    const term = { paste } as unknown as Terminal;
    let active = true;
    vi.mocked(prepareTerminalPaste).mockImplementationOnce(async () => {
      active = false;
      return { kind: 'text', text: 'stale text' };
    });
    await pasteIntoTerminal(term, target, clipboard, 'claude', () => active, vi.fn());
    expect(paste).not.toHaveBeenCalled();
  });
});
