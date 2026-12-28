import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { redactText } from '@conduit/protocol/log-record';

/** Writes these folders as `~`, wherever they stand in a text. */
export function homeMask(
  homes: string[],
  platform: NodeJS.Platform = process.platform,
): (text: string) => string {
  const windows = platform === 'win32';
  const patterns = [...new Set(homes)].flatMap((home) => {
    const parts = home.split(windows ? /[\\/]+/ : /\/+/);
    if (!parts.at(-1)) parts.pop();
    // A drive or `/` alone is no one's home, and would match every path.
    if (parts.length < 2) return [];
    // A path can be inside JSON or an address, where separators are doubled and spaces escaped.
    const path = parts
      .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replaceAll(' ', '(?: |%20)'))
      .join(windows ? '[\\\\/]+' : '\\/+');
    // Whole names only: `/home/ann` is not in `/home/anna`, nor in `/mnt/home/ann`.
    return new RegExp(
      `(?<![\\p{L}\\p{N}_.~-])${path}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])`,
      platform === 'linux' ? 'gu' : 'giu',
    );
  });
  return (text) => patterns.reduce((out, pattern) => out.replace(pattern, '~'), text);
}

function ownHomes(): string[] {
  let home: string;
  try {
    home = homedir();
  } catch {
    // A user without a home folder has none to hide.
    return [];
  }
  try {
    return [home, realpathSync(home)];
  } catch {
    // It doesn't exist, so no link leads to it either.
    return [home];
  }
}

let hideHome: ((text: string) => string) | undefined;

/** What every text in a log file on this computer goes through. */
export function maskLogText(text: string): string {
  hideHome ??= homeMask(ownHomes());
  return hideHome(redactText(text));
}
