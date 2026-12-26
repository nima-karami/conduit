import { expect, it } from 'vitest';
import { cliName } from './new-session-strings';

it('names an agent program by either id an engine gives it', () => {
  expect(cliName('codex')).toBe('Codex');
  expect(cliName('cli:codex')).toBe('Codex');
  expect(cliName('claude')).toBe('Claude Code');
  expect(cliName('bash')).toBe('bash');
});
