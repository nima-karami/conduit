import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  createErrorLimiter,
  formatRecord,
  type LogRecord,
  type LogSource,
} from '@conduit/protocol/log-record';
import {
  LOG_ROLL_BYTES,
  type LogFileInfo,
  logsToDelete,
  shouldRoll,
  tailLines,
} from '@conduit/workspace/logging';
import { maskLogText } from './home-folder';
import { currentTrace } from './trace';

interface LogPath {
  path: string;
  /** Names of rolled files from before this version, matched whole. */
  legacy?: RegExp;
  onFailure?: (error: unknown) => void;
}

export interface LogFile {
  /** Never throws. */
  write(r: LogRecord): void;
  /** Writes the counts of repeats still open. For a normal stop; a later write still works. */
  close(): void;
}

const RETRY_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Log files are for their user only; Windows ignores the mode. */
const MODE = 0o600;

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The log's own files in its folder. Looking changes nothing. */
function logFolder(o: LogPath) {
  const report = (error: unknown) => o.onFailure?.(error);
  const dir = path.dirname(o.path);
  const activeName = path.basename(o.path);
  const stem = activeName.replace(/\.log$/, '');
  const rolledName = new RegExp(
    `^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{8}T\\d{9}Z-\\d+\\.log$`,
  );
  // Exact names only: the folder can hold files that must never be touched.
  const isRolled = (name: string) => rolledName.test(name) || o.legacy?.exec(name)?.[0] === name;

  /** Null for a file that isn't there; links are not followed. */
  function statOf(file: string): fs.Stats | null {
    try {
      return fs.lstatSync(file);
    } catch (error) {
      if (!isMissing(error)) report(error);
      return null;
    }
  }

  /** Regular files only: links and folders are never changed, counted or deleted. */
  function rolledFiles(): LogFileInfo[] {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch (error) {
      if (!isMissing(error)) report(error);
      return [];
    }
    return names.filter(isRolled).flatMap((name) => {
      const stat = statOf(path.join(dir, name));
      return stat?.isFile() ? [{ name, size: stat.size, mtimeMs: stat.mtimeMs }] : [];
    });
  }

  return { dir, stem, activeName, report, statOf, rolledFiles };
}

/** Only the process that writes the log calls this: it also rolls and deletes. */
export function createLogFile(o: LogPath & { source: LogSource; now?: () => number }): LogFile {
  const now = o.now ?? Date.now;
  const { dir, stem, activeName, report, statOf, rolledFiles } = logFolder(o);

  function restrict(): void {
    for (const name of [activeName, ...rolledFiles().map((file) => file.name)]) {
      const file = path.join(dir, name);
      if (!statOf(file)?.isFile()) continue;
      try {
        fs.chmodSync(file, MODE);
      } catch (error) {
        if (!isMissing(error)) report(error);
      }
    }
  }

  function prune(): void {
    for (const name of logsToDelete(rolledFiles(), now())) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch (error) {
        if (!isMissing(error)) report(error);
      }
    }
  }

  function firstTs(): number | null {
    const head = Buffer.alloc(64);
    try {
      const fd = fs.openSync(o.path, 'r');
      try {
        fs.readSync(fd, head, 0, head.length, 0);
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if (!isMissing(error)) report(error);
      return null;
    }
    // The time is the first field of every record; versions up to 0.84 named it `ts`.
    const found = /^\{"(?:time":"([^"]+)"|ts":(\d+)[,}])/.exec(head.toString('utf8'));
    if (!found) return null;
    const ts = found[1] ? Date.parse(found[1]) : Number(found[2]);
    return Number.isNaN(ts) ? null : ts;
  }

  let rollRetryAt = 0;
  let rollFailing = false;

  function rollIfDue(): void {
    const at = now();
    if (at < rollRetryAt) return;
    // Read just before renaming: another process may have rolled this file a moment ago.
    const stat = statOf(o.path);
    if (!stat?.isFile() || !shouldRoll(stat.size, firstTs(), at)) return;
    const time = new Date(at).toISOString().replace(/[-:.]/g, '');
    try {
      fs.renameSync(o.path, path.join(dir, `${stem}-${time}-${process.pid}.log`));
    } catch (error) {
      if (isMissing(error)) return;
      // On Windows another program can hold the file: go on in it and try again later.
      rollRetryAt = at + RETRY_MS;
      if (!rollFailing) report(error);
      rollFailing = true;
      return;
    }
    rollFailing = false;
    prune();
  }

  let checkedDay = Number.NaN;

  /** At start and at the first write of each day; no timer, so nothing to stop. */
  function maintain(): void {
    checkedDay = Math.floor(now() / DAY_MS);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      report(error);
    }
    restrict();
    rollIfDue();
    prune();
  }

  let lost = 0;
  let writeRetryAt = 0;

  function append(line: string): void {
    const at = now();
    if (at < writeRetryAt) {
      lost++;
      return;
    }
    if (Math.floor(at / DAY_MS) !== checkedDay) maintain();
    // The size is read each time, never remembered: more than one process can write here.
    else if ((statOf(o.path)?.size ?? 0) >= LOG_ROLL_BYTES) rollIfDue();
    // On a line of its own: a full disk can have cut the last one short.
    const cut = lost > 0 && (statOf(o.path)?.size ?? 0) > 0;
    const notice = lost
      ? `${cut ? '\n' : ''}${formatRecord({ ts: at, level: 'warn', scope: 'log', msg: 'lines lost', data: { count: lost } }, o.source, maskLogText)}\n`
      : '';
    try {
      // The folder can have been deleted. Not at the first failure: whoever deletes a profile that
      // still has a program in it would find the folder back at once.
      if (lost) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(o.path, `${notice}${line}\n`, { mode: MODE });
      lost = 0;
    } catch (error) {
      if (!lost) report(error);
      lost++;
      writeRetryAt = at + RETRY_MS;
    }
  }

  const limiter = createErrorLimiter();

  function writeAll(records: () => LogRecord[]): void {
    try {
      for (const r of records()) append(formatRecord(r, o.source, maskLogText));
    } catch (error) {
      report(error);
    }
  }

  maintain();
  return {
    // Stamped before the limiter: a count of repeats stands for many actions and gets no id.
    write: (r) => writeAll(() => limiter.admit({ ...r, traceId: currentTrace() })),
    close: () => writeAll(() => limiter.flush(Number.POSITIVE_INFINITY)),
  };
}

/** The end of a file, from the first whole line inside `maxBytes`. */
function readEnd(
  file: string,
  maxBytes: number,
  report: (error: unknown) => void,
): { text: string; bytes: number } {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      // One byte early, to tell a line that starts at the limit from the middle of one.
      const start = Math.max(0, size - maxBytes - 1);
      const buffer = Buffer.alloc(size - start);
      const read = fs.readSync(fd, buffer, 0, buffer.length, start);
      const text = buffer.toString('utf8', 0, read);
      const whole = start === 0 ? text : text.slice(text.indexOf('\n') + 1 || text.length);
      return { text: whole, bytes: read };
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (!isMissing(error)) report(error);
    return { text: '', bytes: 0 };
  }
}

/** The last lines, reading on into rolled files when the active one is short. For any process. */
export function readLogTail(o: LogPath, lines: number, maxBytes: number): string {
  if (lines <= 0) return '';
  const { dir, report, rolledFiles } = logFolder(o);
  const older = rolledFiles()
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
    .map((file) => path.join(dir, file.name));
  let text = '';
  let left = maxBytes;
  for (const file of [o.path, ...older]) {
    const end = readEnd(file, left, report);
    if (end.text) text = `${end.text.replace(/\n?$/, '\n')}${text}`;
    left -= end.bytes;
    if (left <= 0 || text.split('\n').length > lines) break;
  }
  return tailLines(text, lines);
}
