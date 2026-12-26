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

const file = (size: number) => async (): Promise<PreviewStat> => ({ kind: 'file', size });
const identity = async (p: string) => p;

describe('previewVerdictForPath — the confinement decision', () => {
  it('serves a file inside a root', async () => {
    const v = await previewVerdictForPath(`${ROOT}/a.html`, ROOT, file(120), identity);
    expect(v.ok).toBe(true);
    if (!v.ok) throw new Error('expected ok');
    expect(v.contentType).toBe('text/html');
    expect(v.path).toBe(`${ROOT}/a.html`);
  });

  it('refuses a path outside every root', async () => {
    const v = await previewVerdictForPath('/etc/passwd', ROOT, file(12), identity);
    expect(v.ok).toBe(false);
    if (v.ok) throw new Error('expected a refusal');
    expect(v.reason).toBe('blocked');
    expect(v.status).toBe(404);

    // Real path lands back INSIDE a root, so only the lexical check can refuse this one.
    const decoy = await previewVerdictForPath(
      '/etc/passwd',
      ROOT,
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
      ROOT,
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
      ROOT,
      async () => ({ kind: 'other' }),
      identity,
    );
    expect(dir.ok).toBe(false);
    if (dir.ok) throw new Error('expected a refusal');
    expect(dir.reason).toBe('missing');
    expect(dir.status).toBe(404);

    const gone = await previewVerdictForPath(
      `${ROOT}/gone.html`,
      ROOT,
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
      ROOT,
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
      ROOT,
      file(MAX_PREVIEW_BYTES + 1),
      identity,
    );
    expect(over.ok).toBe(false);
    if (over.ok) throw new Error('expected a refusal');
    expect(over.reason).toBe('too-large');
    expect(over.status).toBe(413);

    const atCap = await previewVerdictForPath(
      `${ROOT}/big.html`,
      ROOT,
      file(MAX_PREVIEW_BYTES),
      identity,
    );
    expect(atCap.ok).toBe(true);
  });
});

describe('the root tokens', () => {
  const tokens = (fill: number) => createPreviewTokens(Buffer.alloc(32, fill));
  const [a, b] = ['/work/alpha', '/work/beta'];

  it('gives each root a stable token of its own and resolves it back', () => {
    const { tokenFor, rootOf } = tokens(1);
    expect(tokenFor(a)).toBe(tokenFor(a));
    expect(tokenFor(b)).not.toBe(tokenFor(a));
    expect(rootOf(tokenFor(a), [])).toBe(a);
    expect(rootOf(tokenFor(b), [])).toBe(b);
    expect(isValidRootToken(tokenFor(a))).toBe(true);
    expect(rootOf('nosuchtokenatall', [a, b])).toBeUndefined();
  });

  it('still knows the token of an open root after a restart, and of no other', () => {
    const token = tokens(1).tokenFor(a);
    expect(tokens(1).rootOf(token, [b, a])).toBe(a);
    expect(tokens(1).rootOf(token, [b])).toBeUndefined();
    expect(tokens(2).rootOf(token, [b, a])).toBeUndefined();
  });
});
