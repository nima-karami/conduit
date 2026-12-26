import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { checkAgentsText } from '@conduit/workspace/config';
import {
  CONFIG_FILE_MAX_BYTES,
  type ConfigFile,
} from '@conduit/workspace/contracts/machine-config';
import { judgePersistedVersion } from '@conduit/workspace/contracts/session-identity';
import { compileLimitRules, parseLimitRulesFile } from '@conduit/workspace/limit-rules';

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

const NAMES = { agents: 'agents.json', limits: 'limit-rules.json' } as const;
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

function isNewerLimitRules(text: string): boolean {
  try {
    const doc: unknown = JSON.parse(text);
    return (
      typeof doc === 'object' &&
      doc !== null &&
      'version' in doc &&
      judgePersistedVersion('limit-rules.json', doc.version) === 'newer'
    );
  } catch {
    // The checked editor can repair malformed JSON that was read successfully.
    return false;
  }
}

function checkLimitRules(text: string): string | null {
  let parsed: ReturnType<typeof parseLimitRulesFile>;
  try {
    parsed = parseLimitRulesFile(text);
  } catch (error) {
    return error instanceof SyntaxError
      ? 'limit-rules.json is not valid JSON'
      : error instanceof Error
        ? error.message
        : 'Cannot read limit-rules.json';
  }
  if (parsed.version === 'newer') return 'limit-rules.json is from a newer version';
  const invalid = parsed.invalid[0] ?? compileLimitRules(parsed.rules).invalid[0];
  return invalid ? `${invalid.id}: ${invalid.error}` : null;
}

export function createConfigFiles(userData: string): ConfigFiles {
  return {
    read(file) {
      if (!Object.hasOwn(NAMES, file)) return { ok: false, error: 'unavailable' };
      return readConfig(join(userData, NAMES[file]));
    },
    write(file, baseRev, text) {
      if (!Object.hasOwn(NAMES, file)) return { ok: false, error: 'unavailable' };
      if (Buffer.byteLength(text) > CONFIG_FILE_MAX_BYTES) return { ok: false, error: 'too_large' };
      const path = join(userData, NAMES[file]);
      const previous = readConfig(path);
      if (!previous.ok) return previous;
      if (file === 'limits' && previous.rev !== 'absent' && isNewerLimitRules(previous.text)) {
        return { ok: false, error: 'unavailable' };
      }
      if (baseRev !== previous.rev) return { ok: false, error: 'stale' };

      if (file === 'agents') {
        const checked = checkAgentsText(text);
        if (!checked.ok) return { ok: false, error: 'invalid_value', message: checked.message };
      } else {
        const message = checkLimitRules(text);
        if (message) return { ok: false, error: 'invalid_value', message };
      }

      const rev = revOf(text);
      if (rev === previous.rev) return { ok: true, rev };
      try {
        if (file === 'agents' && previous.rev !== 'absent') {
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
