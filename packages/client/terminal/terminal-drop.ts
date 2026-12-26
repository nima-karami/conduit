import { split } from '@conduit/workspace/contracts/machine-id';

// Drag-and-drop of files from the Files explorer onto a terminal, to insert a path
// reference at the prompt. The drag source (the file tree) tags the drag with this MIME
// so a terminal only reacts to explorer drags, not arbitrary text/HTML drops.

export const TERMINAL_PATH_MIME = 'application/x-conduit-path';

export const UNSAFE_TERMINAL_DROP = 'This path contains characters that cannot be pasted safely.';

export function hasUnsafeTerminalDropName(path: string, remoteWindows = false): boolean {
  // PowerShell and cmd expand different characters inside double quotes. The agent
  // may read its own input or switch shells, so platform alone cannot pick an escape.
  return /[\p{Cc}\u2028\u2029]/u.test(path) || (remoteWindows && /[$\x60"%!“”]/u.test(path));
}

/** A path reference includes a space so another item can follow it. */
export function formatPathForTerminal(path: string, windows: boolean): string {
  const nativePath = windows ? path.replaceAll('/', '\\') : path;
  return quoteTerminalPath(nativePath, windows) + ' ';
}

export function explorerPathDrop(
  path: string,
  terminalMachine: string | null,
  machineName: (id: string) => string | undefined,
  thisMachine: string | null,
  localWindows: boolean,
): { text: string } | { message: string } {
  const source = split(path);
  if ((source.machine ?? thisMachine) !== (terminalMachine ?? thisMachine)) {
    const name = source.machine
      ? (machineName(source.machine) ?? 'another machine')
      : 'this computer';
    return { message: 'That file is on ' + name + '.' };
  }
  const local = terminalMachine === null || terminalMachine === thisMachine;
  const windows = local ? localWindows : /^(?:[a-z]:[\\/]|\\\\)/i.test(source.id);
  if (hasUnsafeTerminalDropName(source.id, !local && windows))
    return { message: UNSAFE_TERMINAL_DROP };
  return { text: formatPathForTerminal(source.id, windows) };
}

/** The drop effect a terminal shows for a drag whose source allows `effectAllowed`: copy when
 *  the source allows it, else whatever it does allow — an effect outside it cancels the drop
 *  (a web tab's drag, say, is move-only). */
export function terminalDropEffect(effectAllowed: string): DataTransfer['dropEffect'] {
  if (effectAllowed === 'none') return 'none';
  if (effectAllowed === 'uninitialized' || effectAllowed === 'all') return 'copy';
  if (effectAllowed.startsWith('copy')) return 'copy';
  if (effectAllowed.startsWith('link')) return 'link';
  return 'move';
}

export function isImageDropPath(path: string): boolean {
  return /\.(?:png|jpe?g|gif|webp)$/i.test(path);
}

function quoteTerminalPath(path: string, windows: boolean, aider = false): string {
  if (windows && path.includes('\\')) return `"${path}"`;
  if (/^[a-z0-9_./:-]+$/i.test(path)) return path;
  if (windows || aider) return `"${path}"`;
  return `'${path.replaceAll("'", "'\\''")}'`;
}

export function formatStagedImagePaths(
  paths: readonly string[],
  windows: boolean,
  agentId: string | undefined,
): string[] {
  const aider = agentId === 'aider' || agentId === 'cli:aider';
  const quoted = paths.map((path) => quoteTerminalPath(path, windows, aider));
  if (aider) return [`/add ${quoted.join(' ')} `];
  return quoted.map((path) => `${path} `);
}
