import { expect, test } from 'vitest';
import { neverServedReason } from './never-served';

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

test.each([
  '/r/.Claude/settings.json',
  '/r/.SSH/a',
  'C:\\Users\\x\\.SSH\\a',
  '/r/.aws/key',
  '/r/.azure/accessTokens.json',
  '/r/.config/gcloud/configurations/config_default',
  '/r/Library/Keychains/login.keychain-db',
  '/r/.config/GH',
  '/r/.docker/config.json',
  '/r/.kube/config',
  '/r/.config/gh/hosts.yml',
  '/r/.gnupg/key',
  '/r/.password-store/pass',
  '/r/.mozilla/firefox/profile',
  '/r/.config/google-chrome/p',
  '/r/.config/chromium/p',
  '/r/.config/BraveSoftware/p',
  '/r/Library/Application Support/Google/p',
  '/r/Library/Application Support/Firefox/p',
  '/r/Library/Application Support/BraveSoftware/p',
  'C:\\Users\\x\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\p',
  'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\p',
  'C:\\Users\\x\\AppData\\Local\\Chromium\\User Data\\p',
  'C:\\Users\\x\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data\\p',
  'C:\\Users\\x\\AppData\\Local\\Microsoft\\Edge\\User Data\\p',
])('denies credential and browser path %s', (abs) => {
  expect(neverServedReason(abs, '/r')).toBe('never_served');
});

test('preserves the Windows skill carve-out', () => {
  expect(
    neverServedReason('C:\\Users\\x\\.claude\\skills\\a\\SKILL.md', 'C:\\Users\\x'),
  ).toBeUndefined();
});

test.each([
  '.npmrc',
  '.netrc',
  '.pypirc',
  'folder/id.pem',
  'api.key',
  '.aws/config',
  '.azure/config',
  '.kube/config',
  '.docker/config.json',
  '.config/gcloud/token',
  '.config/gh/key',
  '.conduit/session',
  '.config/Conduit/agents.json',
  'Library/Application Support/Conduit (dev)/sessions.json',
  'AppData/Roaming/Conduit/settings.json',
])('refuses either case and separator for %s', (name) => {
  for (const path of [name.toLowerCase(), name.toUpperCase()]) {
    expect(neverServedReason(`/home/test/${path}`, '/home/test')).toBe('never_served');
    expect(
      neverServedReason(`C:\\Users\\test\\${path.replaceAll('/', '\\')}`, 'C:\\Users\\test'),
    ).toBe('never_served');
  }
});
