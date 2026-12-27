import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createLogFile, type LogFile, readLogTail } from '@conduit/node-support/log-file';
import {
  buildDiagnosticsHeader,
  type DiagnosticsInfo,
  formatRecord,
  type LogLevel,
  type LogRecord,
  levelEnabled,
  redactRecord,
  redactText,
} from '@conduit/workspace/logging';
import { app } from 'electron';

/** Bound the recent-tail surfaced in Settings→About: at most this many lines or bytes. */
const TAIL_MAX_LINES = 200;
const TAIL_MAX_BYTES = 256 * 1024;

/** The daily files versions up to 0.84 wrote. */
const DAILY_LOGS = /^conduit-\d{8}(-\d+)?\.log$/;

type Scope = string;
type Level = Exclude<LogLevel, 'off'>;

/**
 * The app's logger. Each `log.<level>(scope, msg, data?)` runs a cheap level gate BEFORE
 * formatting, appends one redacted JSONL line under userData/logs (a temp dir under CONDUIT_E2E so
 * the smoke suite never pollutes the real profile) and, in dev only (`!app.isPackaged`), mirrors
 * to the console. A write that fails is never thrown into a caller.
 */
export class Logger {
  private level: LogLevel;
  private readonly dir: string;
  private readonly appPath: string;
  private readonly appLog: LogFile;

  constructor(level: LogLevel) {
    this.level = level;
    // Keep the smoke suite (and any CONDUIT_E2E run) out of the real userData dir. The
    // e2e scenario reads this temp dir to assert a JSONL record was written.
    this.dir =
      process.env.CONDUIT_E2E === '1'
        ? path.join(os.tmpdir(), 'conduit-e2e-logs')
        : path.join(app.getPath('userData'), 'logs');
    this.appPath = path.join(this.dir, 'conduit.log');
    this.appLog = createLogFile({
      path: this.appPath,
      legacy: DAILY_LOGS,
      onFailure: (error) => {
        if (!app.isPackaged) console.error('[logger] log file failed', error);
      },
    });
  }

  /** Absolute path to the logs directory (used by revealLogs + the e2e assertion). */
  logsDir(): string {
    return this.dir;
  }

  /** Live level update when the user changes it in Settings — no restart. */
  setLevel(level: LogLevel): void {
    this.level = level;
  }

  /** True when logging is disabled (`off`); callers surface a friendly note instead of a tail. */
  isOff(): boolean {
    return this.level === 'off';
  }

  /** The last `n` lines of the app's log, bounded, for the Settings→About tail. */
  readTail(n: number): string {
    return this.tailOf({ path: this.appPath, legacy: DAILY_LOGS }, n);
  }

  private tailOf(log: { path: string; legacy?: RegExp }, n: number): string {
    // Redacted again here: lines written by earlier versions never were. A line at a time, so that
    // a cut-off shape can't take the lines after it.
    return readLogTail(log, Math.min(n, TAIL_MAX_LINES), TAIL_MAX_BYTES)
      .split('\n')
      .map(redactText)
      .join('\n');
  }

  /**
   * Assemble a diagnostics bundle (Slice B): a version/OS header (NOT a process.env dump) +
   * the tails of the app's and the server's logs. Writes a single
   * `conduit-diagnostics-<ts>.txt` into the logs dir and returns its absolute path so the
   * caller can reveal it. Best-effort: returns null on any failure (never throws).
   */
  buildDiagnostics(info: Omit<DiagnosticsInfo, 'ts'>): string | null {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const header = buildDiagnosticsHeader({ ...info, ts: Date.now() });
      const body = this.isOff()
        ? '(logging is off — no recent log content)'
        : this.readTail(TAIL_MAX_LINES);
      const out = path.join(this.dir, `conduit-diagnostics-${Date.now()}.txt`);
      const server = this.tailOf(
        { path: path.join(app.getPath('userData'), 'server.log') },
        TAIL_MAX_LINES,
      );
      fs.writeFileSync(
        out,
        `${header}${body}\n\n=== server.log ===\n${server || '(server log unavailable)'}\n`,
        { mode: 0o600 },
      );
      return out;
    } catch {
      return null;
    }
  }

  error(scope: Scope, msg: string, data?: Record<string, unknown>): void {
    this.emit('error', scope, msg, data);
  }
  warn(scope: Scope, msg: string, data?: Record<string, unknown>): void {
    this.emit('warn', scope, msg, data);
  }
  info(scope: Scope, msg: string, data?: Record<string, unknown>): void {
    this.emit('info', scope, msg, data);
  }
  debug(scope: Scope, msg: string, data?: Record<string, unknown>): void {
    this.emit('debug', scope, msg, data);
  }
  trace(scope: Scope, msg: string, data?: Record<string, unknown>): void {
    this.emit('trace', scope, msg, data);
  }

  private emit(level: Level, scope: Scope, msg: string, data?: Record<string, unknown>): void {
    if (!levelEnabled(this.level, level)) return;
    const record: LogRecord = { ts: Date.now(), level, scope, msg };
    if (data) record.data = data;
    this.appLog.append(formatRecord(record));
    if (!app.isPackaged) {
      const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      const shown = redactRecord(record);
      fn(`[${shown.scope}] ${shown.msg}`, shown.data ?? '');
    }
  }
}
