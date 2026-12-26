import type { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import {
  pathForDroppedFile,
  prepareTerminalPaste,
  settleTerminalPaste,
} from '../../../client/bridge';
import { pasteIntoTerminal } from '../../../client/terminal/terminal-paste';
import type { TerminalPasteResult } from './terminal-paste';

vi.mock('../../../client/bridge', () => ({
  prepareTerminalPaste: vi.fn(),
  settleTerminalPaste: vi.fn(),
  pathForDroppedFile: vi.fn(() => '/original/image file.png'),
}));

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
      return {
        kind: 'paths',
        paths: ['/staged/image.png'],
        windows: false,
        cleanupId: 'discard-me',
      };
    });
    const feedback = vi.fn();
    await pasteIntoTerminal(term, target, clipboard, 'claude', () => active, feedback);
    expect(paste).not.toHaveBeenCalled();
    expect(feedback).toHaveBeenCalledWith(expect.stringContaining('lost focus'), 'info');
    expect(settleTerminalPaste).toHaveBeenCalledWith('discard-me', false);
  });

  it('continues the queue after a delivery throws', async () => {
    const paste = vi.fn().mockImplementationOnce(() => {
      throw new Error('unavailable');
    });
    const term = { paste } as unknown as Terminal;
    vi.mocked(prepareTerminalPaste)
      .mockResolvedValueOnce({ kind: 'text', text: 'first' })
      .mockResolvedValueOnce({ kind: 'text', text: 'second' });
    const feedback = vi.fn();
    const first = pasteIntoTerminal(term, target, clipboard, 'codex', () => true, feedback);
    const second = pasteIntoTerminal(term, target, clipboard, 'codex', () => true, feedback);
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    expect(paste.mock.calls).toEqual([['first'], ['second']]);
    expect(feedback).toHaveBeenCalledOnce();
  });

  it('inserts a local drop path without opening the file or enforcing the link cap', async () => {
    const paste = vi.fn();
    const read = vi.fn();
    const term = { paste } as unknown as Terminal;
    vi.mocked(prepareTerminalPaste).mockClear();
    const files = [
      { name: 'image file.png', size: 100 * 1024 * 1024, arrayBuffer: read },
    ] as unknown as File[];
    await pasteIntoTerminal(term, target, { kind: 'drop', files }, 'codex', () => true, vi.fn());
    expect(paste).toHaveBeenCalledWith("'/original/image file.png' ");
    expect(read).not.toHaveBeenCalled();
    expect(prepareTerminalPaste).not.toHaveBeenCalled();
  });

  it('reports a missing local drop path without pasting', async () => {
    const paste = vi.fn();
    const term = { paste } as unknown as Terminal;
    const feedback = vi.fn();
    vi.mocked(pathForDroppedFile).mockReturnValueOnce('');
    const files = [{ name: 'image.png' }] as unknown as File[];
    await pasteIntoTerminal(term, target, { kind: 'drop', files }, 'codex', () => true, feedback);
    expect(feedback).toHaveBeenCalledWith('Paste failed: could not find the dropped image file.');
    expect(paste).not.toHaveBeenCalled();
  });
});
