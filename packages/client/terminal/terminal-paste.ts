import { split } from '@conduit/workspace/contracts/machine-id';
import {
  isTerminalAttachmentPath,
  TERMINAL_IMAGE_BYTES,
  TERMINAL_IMAGE_COUNT,
} from '@conduit/workspace/contracts/terminal-images';
import type {
  TerminalPastePayload,
  TerminalPasteResult,
  TerminalPasteTarget,
} from '@conduit/workspace/workbench/contracts/terminal-paste';
import type { Terminal } from '@xterm/xterm';
import { pathForDroppedFile, prepareTerminalPaste, settleTerminalPaste } from '../bridge';
import {
  formatStagedImagePaths,
  hasUnsafeTerminalDropName,
  UNSAFE_TERMINAL_DROP,
} from './terminal-drop';

export type TerminalPasteSource = { kind: 'clipboard' } | { kind: 'drop'; files: File[] };

const pending = new WeakMap<Terminal, Promise<void>>();

export function pasteIntoTerminal(
  term: Terminal,
  target: TerminalPasteTarget,
  source: TerminalPasteSource,
  agentId: string | undefined,
  isActive: () => boolean,
  showFeedback: (message: string, variant?: 'info' | 'error') => void,
): Promise<void> {
  if (!isActive()) return Promise.resolve();
  let blurred = false;
  const textarea = term.textarea;
  const onBlur = () => {
    blurred = true;
  };
  textarea?.addEventListener('blur', onBlur, { once: true });
  const stillActive = () => !blurred && isActive();
  const local = !split(target.sessionId).machine;
  const prepared = (async (): Promise<TerminalPasteResult> => {
    try {
      if (
        source.kind === 'drop' &&
        source.files.some((file) => hasUnsafeTerminalDropName(file.name))
      ) {
        return { kind: 'error', message: UNSAFE_TERMINAL_DROP };
      }
      if (source.kind === 'drop' && local) {
        const paths = source.files.map(pathForDroppedFile).filter(Boolean);
        return paths.length
          ? { kind: 'paths', paths, windows: /Win/i.test(navigator.platform) }
          : { kind: 'error', message: 'Paste failed: could not find the dropped image file.' };
      }
      if (
        source.kind === 'drop' &&
        (source.files.length > TERMINAL_IMAGE_COUNT ||
          source.files.reduce((size, file) => size + file.size, 0) > TERMINAL_IMAGE_BYTES)
      ) {
        return {
          kind: 'error',
          message:
            'Drop up to 8 files totaling 8 MiB here. For larger files or folders, use File Explorer.',
        };
      }
      const payload: TerminalPastePayload =
        source.kind === 'clipboard'
          ? source
          : {
              kind: 'drop',
              files: await Promise.all(
                source.files.map(async (file) => ({
                  name: file.name,
                  data: await file.arrayBuffer(),
                })),
              ),
            };
      if (!stillActive()) return { kind: 'none' };
      return await prepareTerminalPaste(target, payload);
    } catch {
      return { kind: 'error', message: 'Paste failed: clipboard or terminal is unavailable.' };
    }
  })();
  // Read each clipboard at its own gesture, even if an earlier image is still being staged.
  const deliver = async () => {
    const result = await prepared;
    let used = false;
    const cleanupId = result.kind === 'paths' ? result.cleanupId : undefined;
    try {
      if (!stillActive()) {
        if (cleanupId)
          showFeedback('Image paste canceled because the terminal lost focus.', 'info');
        return;
      }
      if (result.kind === 'error') showFeedback(result.message);
      if (result.kind === 'text') term.paste(result.text);
      if (result.kind === 'paths') {
        if (!result.paths.every(isTerminalAttachmentPath)) {
          showFeedback('Paste failed: the terminal returned an invalid image path.');
          return;
        }
        if (
          result.paths.some((path) => hasUnsafeTerminalDropName(path, !local && result.windows))
        ) {
          showFeedback(UNSAFE_TERMINAL_DROP);
          return;
        }
        for (const text of formatStagedImagePaths(result.paths, result.windows, agentId)) {
          term.paste(text);
          used = true;
        }
      }
    } catch {
      showFeedback('Paste failed: terminal input is unavailable.');
    } finally {
      if (cleanupId) {
        try {
          await settleTerminalPaste(cleanupId, used);
        } catch {
          if (!used) showFeedback('The staged image will expire automatically.', 'info');
        }
      }
    }
  };
  const delivered = (pending.get(term) ?? Promise.resolve()).then(deliver, deliver);
  pending.set(term, delivered);
  return delivered.finally(() => {
    textarea?.removeEventListener('blur', onBlur);
    if (pending.get(term) === delivered) pending.delete(term);
  });
}
