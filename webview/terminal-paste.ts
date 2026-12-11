import type { Terminal } from '@xterm/xterm';
import {
  isTerminalAttachmentPath,
  TERMINAL_IMAGE_BYTES,
  TERMINAL_IMAGE_COUNT,
} from '../src/contracts/link-protocol';
import { pathForDroppedFile, prepareTerminalPaste, settleTerminalPaste } from './bridge';
import { formatStagedImagePaths } from './terminal-drop';

export type TerminalPasteTarget = { sessionId: string } | { viewId: string };
export type TerminalPasteSource = { kind: 'clipboard' } | { kind: 'drop'; files: File[] };
export type TerminalPastePayload =
  | { kind: 'clipboard' }
  | { kind: 'drop'; files: { name: string; data: ArrayBuffer }[] };
export type TerminalPasteResult =
  | { kind: 'text'; text: string }
  | { kind: 'paths'; paths: string[]; windows: boolean; cleanupId?: string }
  | { kind: 'none' }
  | { kind: 'error'; message: string };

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
  const prepared = (async (): Promise<TerminalPasteResult> => {
    try {
      if (source.kind === 'drop' && 'sessionId' in target) {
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
        return { kind: 'error', message: 'Paste up to 8 images totaling 8 MiB.' };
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
