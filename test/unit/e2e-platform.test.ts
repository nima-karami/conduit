import { describe, expect, it } from 'vitest';
import {
  defaultShellAgent,
  EXIT_NOT_RUN,
  e2ePlatformSupported,
  isShellPromptLine,
  notRunOutcome,
  notRunReason,
  parseSttySize,
  platformSelection,
  revealLabel,
  uriPathKey,
  windowsOnlySkipMessage,
} from '../e2e/platform.mjs';
import { classify, EXIT_WATCHDOG } from '../e2e/smoke-select.mjs';

describe('e2ePlatformSupported', () => {
  it('runs the whole suite on Windows and Linux only', () => {
    expect(e2ePlatformSupported('win32')).toBe(true);
    expect(e2ePlatformSupported('linux')).toBe(true);
    expect(e2ePlatformSupported('darwin')).toBe(false);
  });
});

describe('not-run scenarios', () => {
  it('uses an exit code nothing else in the e2e tools uses', () => {
    expect([0, 1, 2, 3, EXIT_WATCHDOG]).not.toContain(EXIT_NOT_RUN);
  });

  it('runs only mac-* on a Mac, and mac-* nowhere else', () => {
    expect(notRunReason('mac-menu', 'darwin')).toBeNull();
    expect(notRunReason('paste', 'darwin')).toContain('mac-*');
    expect(notRunReason('tab-mac-like', 'darwin')).not.toBeNull();
    for (const platform of ['linux', 'win32']) {
      expect(notRunReason('paste', platform)).toBeNull();
      expect(notRunReason('mac-menu', platform)).toContain('macOS');
    }
  });

  it('ends a scenario a Mac cannot run with the not-run code, under the runner or not', () => {
    for (const underRunner of [true, false]) {
      const outcome = notRunOutcome('paste', { platform: 'darwin', underRunner });
      expect(outcome?.code).toBe(EXIT_NOT_RUN);
      expect(outcome?.message).toMatch(/^\[paste\] NOT RUN/);
    }
    expect(notRunOutcome('mac-menu', { platform: 'darwin', underRunner: false })).toBeNull();
  });

  it('reports mac-* as a SKIP row where the full suite runs, so a full run stays clean', () => {
    for (const platform of ['linux', 'win32']) {
      const outcome = notRunOutcome('mac-menu', { platform, underRunner: true });
      expect(classify({ status: outcome?.code ?? null, output: outcome?.message })).toBe('SKIP');
      expect(notRunOutcome('mac-menu', { platform, underRunner: false })?.code).toBe(EXIT_NOT_RUN);
      expect(notRunOutcome('paste', { platform, underRunner: true })).toBeNull();
    }
  });
});

describe('platformSelection', () => {
  const pick = (names: string[], platform: string, o = {}) =>
    platformSelection({ names, everything: false, ci: false, platform, ...o });

  it('refuses a named scenario this platform cannot run, naming it', () => {
    for (const ci of [true, false]) {
      const refused = pick(['mac-menu', 'paste'], 'darwin', { ci });
      expect(refused).toMatchObject({ exit: EXIT_NOT_RUN });
      expect(refused).toMatchObject({ message: expect.stringContaining('paste') });
    }
    expect(pick(['mac-menu'], 'linux')).toMatchObject({ exit: EXIT_NOT_RUN });
  });

  it('refuses an empty selection on a Mac rather than passing without running', () => {
    expect(pick([], 'darwin', { ci: true })).toMatchObject({ exit: EXIT_NOT_RUN });
  });

  it('keeps only mac-* when the whole suite is asked for on a Mac', () => {
    expect(pick(['mac-menu', 'paste'], 'darwin', { everything: true })).toEqual({
      names: ['mac-menu'],
    });
  });

  it('leaves Windows and Linux selections alone, mac-* included in CI and full runs', () => {
    for (const platform of ['linux', 'win32']) {
      expect(pick(['paste'], platform)).toEqual({ names: ['paste'] });
      expect(pick(['mac-menu', 'paste'], platform, { ci: true })).toEqual({
        names: ['mac-menu', 'paste'],
      });
      expect(pick(['mac-menu', 'paste'], platform, { everything: true })).toEqual({
        names: ['mac-menu', 'paste'],
      });
      expect(pick([], platform, { ci: true })).toEqual({ names: [] });
    }
  });
});

describe('defaultShellAgent', () => {
  it('is cmd on Windows and bash elsewhere', () => {
    expect(defaultShellAgent('win32')).toBe('shell:cmd');
    expect(defaultShellAgent('linux')).toBe('shell:bash');
  });
});

describe('parseSttySize', () => {
  it('reads "<rows> <cols>" with CRLF or LF and surrounding noise', () => {
    expect(parseSttySize('echo PROBE\r\nPROBE\r\n50 132\r\nuser@host:~$ ')).toEqual({
      rows: 50,
      cols: 132,
    });
    expect(parseSttySize('24 80\n')).toEqual({ rows: 24, cols: 80 });
  });

  it('returns null when no size line is present', () => {
    expect(parseSttySize('PROBE\r\nuser@host:~$ ')).toBeNull();
    expect(parseSttySize('')).toBeNull();
  });
});

describe('windowsOnlySkipMessage', () => {
  it('is null on win32 so the scenario runs', () => {
    expect(windowsOnlySkipMessage('attention', 'cmd.exe shell sessions', 'win32')).toBeNull();
  });

  it('names the scenario and the Windows-only reason elsewhere', () => {
    expect(windowsOnlySkipMessage('attention', 'cmd.exe shell sessions', 'linux')).toBe(
      '[attention] SKIP — Windows-only: cmd.exe shell sessions',
    );
    expect(windowsOnlySkipMessage('paste', 'ConPTY bracketed paste', 'darwin')).toBe(
      '[paste] SKIP — Windows-only: ConPTY bracketed paste',
    );
  });
});

describe('uriPathKey', () => {
  it('normalises separators and prefixes a missing slash on every platform', () => {
    expect(uriPathKey('src\\a.ts', 'linux')).toBe('/src/a.ts');
    expect(uriPathKey('/src/a.ts', 'linux')).toBe('/src/a.ts');
    expect(uriPathKey('C:\\Repo\\A.ts', 'win32')).toBe('/c:/repo/a.ts');
  });

  it('lowercases only on win32, where paths are case-insensitive', () => {
    expect(uriPathKey('/Home/Me/Main.go', 'linux')).toBe('/Home/Me/Main.go');
    expect(uriPathKey('/Home/Me/Main.go', 'win32')).toBe('/home/me/main.go');
  });
});

describe('shellPromptPattern / isShellPromptLine', () => {
  it('matches cmd.exe prompts only on win32', () => {
    expect(isShellPromptLine('C:\\repo>', 'win32')).toBe(true);
    expect(isShellPromptLine('C:\\repo> ', 'win32')).toBe(true);
    expect(isShellPromptLine('user@host:~$ ', 'win32')).toBe(false);
  });

  it('matches $ and # prompts on POSIX', () => {
    expect(isShellPromptLine('user@host:~/repo$ ', 'linux')).toBe(true);
    expect(isShellPromptLine('root# ', 'linux')).toBe(true);
    expect(isShellPromptLine('C:\\repo>', 'linux')).toBe(false);
    expect(isShellPromptLine('build output', 'linux')).toBe(false);
  });
});

describe('revealLabel', () => {
  it('matches the product wording per platform', () => {
    expect(revealLabel('win32')).toBe('Reveal in Explorer');
    expect(revealLabel('darwin')).toBe('Reveal in Finder');
    expect(revealLabel('linux')).toBe('Show in Files');
  });
});
