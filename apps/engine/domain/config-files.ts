import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { checkAgentsText } from '@conduit/workspace/config';
import {
  CONFIG_FILE_MAX_BYTES,
  type ConfigFile,
} from '@conduit/workspace/contracts/machine-config';

export interface ConfigFiles {
  read(
    file: ConfigFile,
  ): { ok: true; rev: string; text: string } | { ok: false; error: 'unavailable' | 'too_large' };
  write(
    file: ConfigFile,
    baseRev: string,
    text: string,
  ):
    | { ok: true; rev: string }
    | { ok: false; error: 'stale' | 'unavailable' | 'too_large' }
    | { ok: false; error: 'invalid_value'; message: string };
}

const NAME = 'agents.json';
const revOf = (text: string): string => createHash('sha256').update(text).digest('hex');
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readConfig(path: string): ReturnType<ConfigFiles['read']> {
  try {
    const named = lstatSync(path, { throwIfNoEntry: false });
    if (!named) return { ok: true, rev: 'absent', text: '' };
    if (!named.isFile()) return { ok: false, error: 'unavailable' };
    if (named.size > CONFIG_FILE_MAX_BYTES) return { ok: false, error: 'too_large' };

    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== named.dev || opened.ino !== named.ino) {
        return { ok: false, error: 'unavailable' };
      }
      const bytes = Buffer.alloc(CONFIG_FILE_MAX_BYTES + 1);
      let used = 0;
      while (used < bytes.length) {
        const count = readSync(fd, bytes, used, bytes.length - used, null);
        if (count === 0) break;
        used += count;
      }
      if (used > CONFIG_FILE_MAX_BYTES) return { ok: false, error: 'too_large' };
      const text = decoder.decode(bytes.subarray(0, used));
      return { ok: true, rev: revOf(text), text };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

export function createConfigFiles(userData: string): ConfigFiles {
  return {
    read(file) {
      if (file !== 'agents') return { ok: false, error: 'unavailable' };
      return readConfig(join(userData, NAME));
    },
    write(file, baseRev, text) {
      if (file !== 'agents') return { ok: false, error: 'unavailable' };
      if (Buffer.byteLength(text) > CONFIG_FILE_MAX_BYTES) return { ok: false, error: 'too_large' };
      const path = join(userData, NAME);
      const previous = readConfig(path);
      if (!previous.ok) return previous;
      if (baseRev !== previous.rev) return { ok: false, error: 'stale' };

      const checked = checkAgentsText(text);
      if (!checked.ok) return { ok: false, error: 'invalid_value', message: checked.message };

      const rev = revOf(text);
      if (rev === previous.rev) return { ok: true, rev };
      try {
        if (previous.rev !== 'absent') {
          atomicWriteFileSync(join(userData, 'agents.previous.json'), previous.text, undefined, {
            mode: 0o600,
          });
        }
        atomicWriteFileSync(path, text, undefined, { mode: 0o600 });
        return { ok: true, rev };
      } catch {
        return { ok: false, error: 'unavailable' };
      }
    },
  };
}
