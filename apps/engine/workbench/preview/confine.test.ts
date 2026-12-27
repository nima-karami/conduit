import { describe, expect, it } from 'vitest';
import { isValidRootToken } from '../../../../packages/workspace/preview-url';
import {
  createPreviewTokens,
  MAX_PREVIEW_BYTES,
  type PreviewStat,
  previewVerdictForPath,
} from './confine';

// POSIX-shaped fixtures ONLY: isInsideRoot branches on process.platform and resolves through
// node:path, so a Windows drive path resolves to nonsense on the ubuntu CI runner that owns
// the gate (packages/workspace/files/path-guard.ts:35, plan Revision 2 S9).
const ROOT = '/work/proj';
const OPENED = { root: ROOT, real: ROOT };

const file = (size: number) => async (): Promise<PreviewStat> => ({ kind: 'file', size });
const identity = async (p: string) => p;

describe('previewVerdictForPath — the confinement decision', () => {
  it('serves a file inside a root', async () => {
    const v = await previewVerdictForPath(`${ROOT}/a.html`, OPENED, file(120), identity);
    expect(v.ok).toBe(true);
    if (!v.ok) throw new Error('expected ok');
    expect(v.contentType).toBe('text/html');
    expect(v.path).toBe(`${ROOT}/a.html`);
  });

  it('refuses a path outside every root', async () => {
    const v = await previewVerdictForPath('/etc/passwd', OPENED, file(12), identity);
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error('expected a refusal');
    expect(v.reason).toBe('blocked');
    expect(v.status).toBe(404);

    // Real path lands back INSIDE a root, so only the lexical check can refuse this one.
    const decoy = await previewVerdictForPath(
      '/etc/passwd',
      OPENED,
      file(12),
      async () => `${ROOT}/decoy.html`,
    );
    expect(decoy.ok).toBe(false);
    if (decoy.ok) throw new Error('expected a refusal');
    expect(decoy.reason).toBe('blocked');
    expect(decoy.status).toBe(404);
  });

  it('refuses a path whose real path escapes the root', async () => {
    // Lexically contained, so isInsideAnyRoot alone passes it; only the realPath re-check
    // catches the symlink escape. This is why both run.
    const v = await previewVerdictForPath(
      `${ROOT}/link.html`,
      OPENED,
      file(40),
      async () => '/elsewhere/secret.html',
    );
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error('expected a refusal');
    expect(v.reason).toBe('blocked');
    expect(v.status).toBe(404);
  });

  it('refuses a directory and a missing file', async () => {
    const dir = await previewVerdictForPath(
      `${ROOT}/sub`,
      OPENED,
      async () => ({ kind: 'other' }),
      identity,
    );
    expect(dir.ok).toBe(false);
    if (dir.ok) throw new Error('expected a refusal');
    expect(dir.reason).toBe('missing');
    expect(dir.status).toBe(404);

    const gone = await previewVerdictForPath(
      `${ROOT}/gone.html`,
      OPENED,
      async () => ({ kind: 'missing' }),
      identity,
    );
    expect(gone.ok).toBe(false);
    if (gone.ok) throw new Error('expected a refusal');
    expect(gone.reason).toBe('missing');
    expect(gone.status).toBe(404);
  });

  it('reports an unreadable file as unreadable, not as missing', async () => {
    // A single nullable stat result collapsed ENOENT and EACCES together, so a file the user
    // could see but not open reported "no longer exists" — a lie about why it failed.
    const denied = await previewVerdictForPath(
      `${ROOT}/locked.html`,
      OPENED,
      async () => ({ kind: 'unreadable', detail: 'EACCES' }),
      identity,
    );
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected a refusal');
    expect(denied.reason).toBe('unreadable');
    expect(denied.status).toBe(500);
    expect(denied.detail).toBe('EACCES');
  });

  it('refuses a file over the cap', async () => {
    const over = await previewVerdictForPath(
      `${ROOT}/big.html`,
      OPENED,
      file(MAX_PREVIEW_BYTES + 1),
      identity,
    );
    expect(over.ok).toBe(false);
    if (over.ok) throw new Error('expected a refusal');
    expect(over.reason).toBe('too-large');
    expect(over.status).toBe(413);

    const atCap = await previewVerdictForPath(
      `${ROOT}/big.html`,
      OPENED,
      file(MAX_PREVIEW_BYTES),
      identity,
    );
    expect(atCap.ok).toBe(true);
  });
});

describe('the root tokens', () => {
  const [a, b] = ['/work/alpha', '/work/beta'];
  const make = (fill: number, links: Record<string, string> = {}) =>
    createPreviewTokens(Buffer.alloc(32, fill), async (root) => links[root] ?? root);
  const tokenOf = async (tokens: ReturnType<typeof make>, root: string) => {
    const granted = await tokens.grant(root);
    if (!granted) throw new Error('no token');
    return granted.token;
  };

  it('gives each root a stable token of its own and resolves it back', async () => {
    const tokens = make(1);
    const [ta, tb] = [await tokenOf(tokens, a), await tokenOf(tokens, b)];
    expect(await tokenOf(tokens, a)).toBe(ta);
    expect(tb).not.toBe(ta);
    expect(tokens.rootOf(ta, [])).toBe(a);
    expect(await tokens.grantOf(tb, [])).toMatchObject({ root: b, real: b });
    expect(isValidRootToken(ta)).toBe(true);
    expect(tokens.rootOf('nosuchtokenatall', [a, b])).toBeUndefined();
    expect(await tokens.grantOf('nosuchtokenatall', [a, b])).toBeUndefined();
  });

  it('still knows the token of an open root after a restart, and of no other', async () => {
    const token = await tokenOf(make(1), a);
    expect(await make(1).grantOf(token, [b, a])).toMatchObject({ root: a, real: a });
    expect(await make(1).grantOf(token, [b])).toBeUndefined();
    expect(await make(2).grantOf(token, [b, a])).toBeUndefined();
  });

  it('knows no token by its first half alone, which only names the root', async () => {
    const token = await tokenOf(make(1), a);
    const forged = token.slice(0, 16) + '0'.repeat(16);
    expect(make(1).rootOf(forged, [a])).toBe(a);
    expect(await make(1).grantOf(forged, [a])).toBeUndefined();
  });

  it('does not follow a root link that leads elsewhere by the time of a restart', async () => {
    const token = await tokenOf(make(1, { [a]: '/real/one' }), a);
    expect(await make(1, { [a]: '/real/one' }).grantOf(token, [a])).toMatchObject({
      real: '/real/one',
    });
    expect(await make(1, { [a]: '/real/two' }).grantOf(token, [a])).toBeUndefined();
  });

  it('makes none for a root that leads nowhere', async () => {
    const tokens = createPreviewTokens(Buffer.alloc(32, 1), async () => {
      throw new Error('ENOENT');
    });
    expect(await tokens.grant(a)).toBeUndefined();
  });
});
