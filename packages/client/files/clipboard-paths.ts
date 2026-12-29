import { split } from '@conduit/workspace/contracts/machine-id';

/** Clipboard paths use the spelling on disk. File operations keep their routed paths. */
export function clipboardPathText(...paths: string[]): string {
  return paths.map((path) => split(path).id).join('\n');
}

/** What was cut or copied in the app. */
export type FilesClipboard = { op: 'move' | 'copy'; paths: string[] } | null;

/** The clipboard once `pasted` has arrived. Something else may have been cut or copied meanwhile. */
export const afterPaste = (now: FilesClipboard, pasted: FilesClipboard): FilesClipboard =>
  pasted?.op === 'move' && now === pasted ? null : now;
