import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Terminal } from '@xterm/xterm';
import { expect, it, vi } from 'vitest';
import { pathForDroppedFile, prepareTerminalPaste } from '../bridge';
import { pasteIntoTerminal } from './terminal-paste';

vi.mock('../bridge', () => ({
  pathForDroppedFile: vi.fn(() => '/desktop-only/image.png'),
  prepareTerminalPaste: vi.fn(async () => ({
    kind: 'paths',
    paths: ["/engine/notes 'draft'.txt"],
    windows: false,
  })),
  settleTerminalPaste: vi.fn(),
}));

it('sends dropped bytes to the selected Engine without inserting the Desktop file path', async () => {
  const paste = vi.fn();
  const sessionId = qualify(crypto.randomUUID(), 'session');
  const data = Uint8Array.of(1, 2, 3);
  const file = new File([data], 'image.png');
  await pasteIntoTerminal(
    { paste } as unknown as Terminal,
    { sessionId },
    { kind: 'drop', files: [file] },
    undefined,
    () => true,
    vi.fn(),
  );
  expect(pathForDroppedFile).not.toHaveBeenCalled();
  expect(prepareTerminalPaste).toHaveBeenCalledWith(
    { sessionId },
    { kind: 'drop', files: [{ name: 'image.png', data: data.buffer }] },
  );
  expect(paste).toHaveBeenCalledWith("'/engine/notes '\\''draft'\\''.txt' ");
});

it('rejects OS drop names with control characters before staging any bytes', async () => {
  vi.mocked(prepareTerminalPaste).mockClear();
  const paste = vi.fn();
  const feedback = vi.fn();
  await pasteIntoTerminal(
    { paste } as unknown as Terminal,
    { sessionId: qualify(crypto.randomUUID(), 'session') },
    { kind: 'drop', files: [new File(['text'], 'line\nbreak.txt')] },
    undefined,
    () => true,
    feedback,
  );
  expect(prepareTerminalPaste).not.toHaveBeenCalled();
  expect(paste).not.toHaveBeenCalled();
  expect(feedback).toHaveBeenCalledWith(
    'This path contains characters that cannot be pasted safely.',
  );
});
