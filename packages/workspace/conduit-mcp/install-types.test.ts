import { describe, expect, it } from 'vitest';
import {
  AGENT_CLIS,
  type CliInstallStatus,
  ConfigFormatError,
  coerceInstallDismissals,
  needsSetup,
} from './install-types';

function cli(c: CliInstallStatus['cli'], found: boolean, state: CliInstallStatus['user']['state']) {
  return { cli: c, found, user: { state, path: `/h/${c}` }, project: null } as CliInstallStatus;
}

describe('install-types', () => {
  it('AGENT_CLIS order is claude, codex, cursor, opencode', () => {
    expect(AGENT_CLIS).toEqual(['claude', 'codex', 'cursor', 'opencode']);
  });

  it('coerceInstallDismissals keeps known true, drops false/unknown/non-object', () => {
    expect(coerceInstallDismissals({ codex: true, claude: false, gemini: true })).toEqual({
      codex: true,
    });
    expect(coerceInstallDismissals({ cursor: 'true', opencode: 1 })).toEqual({});
    for (const v of [null, [], 'x', undefined, 3]) expect(coerceInstallDismissals(v)).toEqual({});
  });

  it('needsSetup: true iff some found CLI is not-installed', () => {
    const base = [
      cli('claude', true, 'installed'),
      cli('codex', false, 'not-installed'),
      cli('cursor', false, 'not-found'),
      cli('opencode', true, 'conflict'),
    ];
    expect(needsSetup({ clis: base })).toBe(false);
    expect(
      needsSetup({ clis: [...base.slice(0, 3), cli('opencode', true, 'not-installed')] }),
    ).toBe(true);
  });

  it('ConfigFormatError carries its code', () => {
    const e = new ConfigFormatError('EGUARD', 'm');
    expect(e.code).toBe('EGUARD');
    expect(e.message).toBe('m');
    expect(e).toBeInstanceOf(Error);
  });
});
