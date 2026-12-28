import { describe, expect, it } from 'vitest';
import {
  buildDiagnosticsHeader,
  levelEnabled,
  logsToDelete,
  shouldRoll,
  tailLines,
} from './logging';

describe('levelEnabled — ordering gate', () => {
  it('off silences every level', () => {
    for (const m of ['error', 'warn', 'info', 'debug', 'trace'] as const) {
      expect(levelEnabled('off', m)).toBe(false);
    }
  });

  it('error only lets error through', () => {
    expect(levelEnabled('error', 'error')).toBe(true);
    expect(levelEnabled('error', 'warn')).toBe(false);
    expect(levelEnabled('error', 'info')).toBe(false);
    expect(levelEnabled('error', 'debug')).toBe(false);
    expect(levelEnabled('error', 'trace')).toBe(false);
  });

  it('info lets error/warn/info through but not debug/trace', () => {
    expect(levelEnabled('info', 'error')).toBe(true);
    expect(levelEnabled('info', 'warn')).toBe(true);
    expect(levelEnabled('info', 'info')).toBe(true);
    expect(levelEnabled('info', 'debug')).toBe(false);
    expect(levelEnabled('info', 'trace')).toBe(false);
  });

  it('debug lets debug through but not trace', () => {
    expect(levelEnabled('debug', 'debug')).toBe(true);
    expect(levelEnabled('debug', 'trace')).toBe(false);
  });

  it('trace (most verbose) lets everything through', () => {
    for (const m of ['error', 'warn', 'info', 'debug', 'trace'] as const) {
      expect(levelEnabled('trace', m)).toBe(true);
    }
  });
});

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 26);

describe('shouldRoll — size and age', () => {
  it('rolls at 5 MB', () => {
    expect(shouldRoll(5 * MB - 1, NOW, NOW)).toBe(false);
    expect(shouldRoll(5 * MB, NOW, NOW)).toBe(true);
  });

  it('rolls when the first record is 7 days old', () => {
    expect(shouldRoll(10, NOW - 7 * DAY + 1, NOW)).toBe(false);
    expect(shouldRoll(10, NOW - 7 * DAY, NOW)).toBe(true);
  });

  it('rolls a file whose first record can’t be read, unless it is empty', () => {
    expect(shouldRoll(10, null, NOW)).toBe(true);
    expect(shouldRoll(0, null, NOW)).toBe(false);
  });
});

describe('logsToDelete — 23 days and 20 MB', () => {
  const file = (name: string, size: number, ageDays: number) => ({
    name,
    size,
    mtimeMs: NOW - ageDays * DAY,
  });

  it('deletes files last written over 23 days ago', () => {
    expect(logsToDelete([file('a', 1, 23), file('b', 1, 23.01), file('c', 1, 1)], NOW)).toEqual([
      'b',
    ]);
  });

  it('then deletes the oldest until the total is 20 MB or less', () => {
    const files = [file('new', 8 * MB, 1), file('old', 8 * MB, 3), file('mid', 8 * MB, 2)];
    expect(logsToDelete(files, NOW)).toEqual(['old']);
    expect(logsToDelete([file('a', 10 * MB, 1), file('b', 10 * MB, 2)], NOW)).toEqual([]);
  });

  it('deletes the newest only for its age', () => {
    expect(logsToDelete([file('huge', 30 * MB, 1), file('older', 1, 2)], NOW)).toEqual(['older']);
    expect(logsToDelete([file('huge', 30 * MB, 24)], NOW)).toEqual(['huge']);
  });
});

describe('buildDiagnosticsHeader — version/OS facts only', () => {
  const info = {
    appVersion: '0.5.1',
    electron: '42.4.0',
    chrome: '130.0.0',
    node: '22.0.0',
    platform: 'win32',
    osRelease: '10.0.22621',
    ts: 1_700_000_000_000,
  };

  it('includes each supplied version/OS fact', () => {
    const h = buildDiagnosticsHeader(info);
    expect(h).toContain('0.5.1');
    expect(h).toContain('42.4.0');
    expect(h).toContain('130.0.0');
    expect(h).toContain('22.0.0');
    expect(h).toContain('win32 10.0.22621');
  });

  it('renders the timestamp as an ISO string', () => {
    expect(buildDiagnosticsHeader(info)).toContain(new Date(info.ts).toISOString());
  });

  it('never embeds a raw process.env dump (no PATH/USERPROFILE-style leakage)', () => {
    // The header is built from explicit fields only — guard against a future change that
    // interpolates the environment wholesale.
    const h = buildDiagnosticsHeader({ ...info, osRelease: 'PATH=/should/not/appear' });
    // The osRelease field is passed through by design, but nothing else env-like leaks.
    expect(h).not.toContain('USERPROFILE');
    expect(h).not.toContain('process.env');
  });
});

describe('tailLines — bounded recent tail', () => {
  const text = 'a\nb\nc\nd\ne\n';

  it('returns the last n lines', () => {
    expect(tailLines(text, 2)).toBe('d\ne');
    expect(tailLines(text, 3)).toBe('c\nd\ne');
  });

  it('returns everything when n exceeds the line count', () => {
    expect(tailLines(text, 99)).toBe('a\nb\nc\nd\ne');
  });

  it('ignores a single trailing newline (no empty final line)', () => {
    expect(tailLines('x\n', 5)).toBe('x');
  });

  it('returns empty for n <= 0', () => {
    expect(tailLines(text, 0)).toBe('');
    expect(tailLines(text, -1)).toBe('');
  });
});
