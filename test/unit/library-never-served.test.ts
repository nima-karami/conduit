import { expect, test } from 'vitest';
import { neverServedReason } from '../../src/library/never-served';

test.each([
  '.claude/.credentials.json',
  '.codex/auth.json',
  '.env.local',
  'id_ed25519',
  'a/private.pem',
  'node_modules/x',
  '.ssh/a',
  '.claude/skills/.ssh/a',
  'a/.env.local/inside',
])('denies %s', (rel) => expect(neverServedReason(`/root/${rel}`, '/root')).toBe('never_served'));
test.each(['.claude/skills/x/SKILL.md', '.codex/AGENTS.md', 'a/notes.md'])('permits %s', (rel) =>
  expect(neverServedReason(`/root/${rel}`, '/root')).toBeUndefined(),
);
