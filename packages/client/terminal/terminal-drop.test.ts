import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it } from 'vitest';
import {
  explorerPathDrop,
  formatPathForTerminal,
  formatStagedImagePaths,
  hasUnsafeTerminalDropName,
  TERMINAL_PATH_MIME,
  terminalDropEffect,
} from './terminal-drop';

describe('formatPathForTerminal', () => {
  it('normalizes to backslashes on Windows and adds a trailing space', () => {
    expect(formatPathForTerminal('C:\\proj/src/app.ts', true)).toBe('"C:\\proj\\src\\app.ts" ');
  });

  it('preserves literal POSIX separators and backslashes', () => {
    expect(formatPathForTerminal('/home/me/app.ts', false)).toBe('/home/me/app.ts ');
    expect(formatPathForTerminal('/home/a\\b.ts', false)).toBe("'/home/a\\b.ts' ");
  });

  it('quotes a path containing whitespace for its shell', () => {
    expect(formatPathForTerminal('C:\\my games/a.ts', true)).toBe('"C:\\my games\\a.ts" ');
    expect(formatPathForTerminal('/home/my files/a.ts', false)).toBe("'/home/my files/a.ts' ");
  });

  it('exposes a stable drag MIME type', () => {
    expect(TERMINAL_PATH_MIME).toBe('application/x-conduit-path');
  });
});

describe('terminalDropEffect', () => {
  it('copies when the drag allows it', () => {
    for (const a of ['copy', 'copyMove', 'copyLink', 'all', 'uninitialized']) {
      expect(terminalDropEffect(a)).toBe('copy');
    }
  });

  it('otherwise picks an effect the drag allows, so the drop is not cancelled', () => {
    expect(terminalDropEffect('move')).toBe('move');
    expect(terminalDropEffect('link')).toBe('link');
    expect(terminalDropEffect('linkMove')).toBe('link');
    expect(terminalDropEffect('none')).toBe('none');
  });
});

describe('staged image paths', () => {
  it('inserts editable Aider file references together', () => {
    expect(
      formatStagedImagePaths(['/work/image one.png', '/work/image2.png'], false, 'cli:aider'),
    ).toEqual(['/add "/work/image one.png" /work/image2.png ']);
  });

  it('quotes POSIX spaces and Windows backslashes for image paths', () => {
    expect(formatStagedImagePaths(['/tmp/image one.png'], false, 'codex')).toEqual([
      "'/tmp/image one.png' ",
    ]);
    expect(formatStagedImagePaths(['C:\\Temp\\image.png'], true, 'codex')).toEqual([
      '"C:\\Temp\\image.png" ',
    ]);
  });
});

describe('Explorer path drops', () => {
  const linux = '11111111-1111-4111-8111-111111111111';
  const windows = '22222222-2222-4222-8222-222222222222';
  const machineName = (id: string) => (id === linux ? 'Build Engine' : undefined);

  it('quotes a remote folder for the receiving machine', () => {
    expect(
      explorerPathDrop(qualify(linux, "/srv/it's here"), linux, machineName, null, true),
    ).toEqual({
      text: "'/srv/it'\\''s here' ",
    });
    expect(
      explorerPathDrop(qualify(windows, 'C:/my files/a.txt'), windows, machineName, null, false),
    ).toEqual({
      text: '"C:\\my files\\a.txt" ',
    });
  });

  it('preserves literal POSIX backslashes when inserted at the prompt', () => {
    expect(explorerPathDrop(qualify(linux, '/srv/a\\b'), linux, machineName, null, true)).toEqual({
      text: "'/srv/a\\b' ",
    });
  });

  it('rejects paths in either direction across machines', () => {
    expect(explorerPathDrop(qualify(linux, '/srv/file'), null, machineName, null, false)).toEqual({
      message: 'That file is on Build Engine.',
    });
    expect(explorerPathDrop('/local/file', linux, machineName, null, false)).toEqual({
      message: 'That file is on this computer.',
    });
  });

  it('treats qualified and unqualified references to this computer as the same machine', () => {
    expect(explorerPathDrop(qualify(linux, '/srv/file'), null, machineName, linux, false)).toEqual({
      text: '/srv/file ',
    });
  });
});

describe('terminal drop input safety', () => {
  const machine = '11111111-1111-4111-8111-111111111111';

  it('derives the receiving platform from a session-only path', () => {
    expect(
      explorerPathDrop(
        qualify(machine, 'C:/with space/report.txt'),
        machine,
        () => undefined,
        null,
        false,
      ),
    ).toEqual({ text: '"C:\\with space\\report.txt" ' });
    expect(
      explorerPathDrop(qualify(machine, '/srv/with space'), machine, () => undefined, null, true),
    ).toEqual({ text: "'/srv/with space' " });
  });

  it('refuses control characters in paths and OS drop names', () => {
    for (const control of ['\n', '\r', '\x1b']) {
      const name = 'report' + control + '.txt';
      expect(hasUnsafeTerminalDropName(name)).toBe(true);
      expect(
        explorerPathDrop(qualify(machine, '/srv/' + name), machine, () => undefined, null, false),
      ).toHaveProperty('message');
    }
  });

  it('preserves local Windows paths that the person dropped', () => {
    expect(explorerPathDrop('C:/srv/$100 % done!.txt', null, () => undefined, null, true)).toEqual({
      text: '"C:\\srv\\$100 % done!.txt" ',
    });
  });

  it('refuses Windows filenames that could be interpreted by the receiving shell', () => {
    for (const fragment of ['$(', '`', '"', '%PATH%', '!PATH!']) {
      expect(
        explorerPathDrop(
          qualify(machine, 'C:/srv/' + fragment + '.txt'),
          machine,
          () => undefined,
          null,
          false,
        ),
      ).toHaveProperty('message');
    }
  });
});
