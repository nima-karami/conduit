import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Renamed in the flexible-agent-contracts S1 slice (spec §4.7): one error vocabulary, no aliases.
const RETIRED = /\b(unknown_handle|invalid_argument|invalid_input)\b/;
const ROOT = join(__dirname, '../..');
const SOURCE_FILE = /\.(ts|tsx|js|mjs|cjs)$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return SOURCE_FILE.test(name) ? [path] : [];
  });
}

describe('retired error codes', () => {
  it.each(['apps', 'packages', 'tools', 'test/e2e'])(
    'no %s file uses a retired error code',
    (dir) => {
      const root = join(ROOT, dir);
      if (!existsSync(root)) return;
      const hits = sourceFiles(root)
        .filter((f) => RETIRED.test(readFileSync(f, 'utf8')))
        .map((f) => f.slice(ROOT.length + 1));
      expect(hits).toEqual([]);
    },
  );
});

// The old private server and the SSH and user links are gone (plan 2026-12-22-one-network, L1).
const GONE =
  /\bssh_(needs_person|unreachable|auth_failed)\b|\bremote(Fs|Git):|\bactivateRemote\b|contracts\/(link-protocol|ssh-link|network-state|remote-principal)\b|\b(parseTrustJson|openNetworkDatabase|createLibraryService|openLibraryGit)\b|protocol\/(contracts|trust|revision|report|key-envelope|wire)\b|tools\/owner\b/;
// Acceptance C11: nothing offers a link. Only the one-time "links replaced" notice speaks of them.
const OFFERS_A_LINK =
  /\blinked (machines?|servers?|users?|people)\b|\b(ssh|user|guest) links?\b|\bssh target\b/i;

describe('removed links and private server', () => {
  const shipped = ['apps', 'packages']
    .flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((f) => !/\.test\.|links-replaced|node_modules|[\\/](dist|build|vendor)[\\/]/.test(f));
  const hits = (pattern: RegExp) =>
    shipped
      .filter((f) => pattern.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(ROOT.length + 1));

  it('has no code left that names what was removed', () => {
    expect(hits(GONE)).toEqual([]);
  });

  it('offers no SSH or user link anywhere', () => {
    expect(hits(OFFERS_A_LINK)).toEqual([]);
  });
});
