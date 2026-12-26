import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { realLeaf } from '../../../../packages/workspace/files/path-guard';
import { buildPreviewUrl, parsePreviewUrl } from '../../../../packages/workspace/preview-url';
import {
  createPreviewTokens,
  type PreviewStat,
  previewStat,
  previewTargetForPath,
  previewVerdictForRequest as verdictForRequest,
} from './confine';

// One origin per root (ADR 0005 §1) only holds if a request under root X's token can never be
// answered with a file of another open root Y. POSIX-shaped fixtures, as in confine.test.ts.
const X = '/work/x';
const Y = '/work/y';
const OPEN = [X, Y];

const tokens = createPreviewTokens(Buffer.alloc(32, 1));
const rootTokenFor = tokens.tokenFor;
const previewVerdictForRequest = (
  ...args: Parameters<typeof verdictForRequest> extends [unknown, ...infer Rest] ? Rest : never
) => verdictForRequest(tokens, ...args);
const file = async (): Promise<PreviewStat> => ({ kind: 'file', size: 10 });
const identity = async (p: string) => p;
// path.join on win32 yields backslashes; normalise so one fake serves both platforms.
const linkTo = (from: string, to: string) => async (p: string) =>
  p.replace(/\\/g, '/').replace(from, to);
const req = (root: string, ...segments: string[]) => ({ token: rootTokenFor(root), segments });

it('uses a hexadecimal alphabet that cannot overlap a Desktop remote alias', () => {
  for (const root of OPEN) expect(rootTokenFor(root)).toMatch(/^[0-9a-f]{32}$/);
});

describe('previewVerdictForRequest — a token answers only for its own root', () => {
  it('refuses a link inside X whose real path is a file of open root Y', async () => {
    const realPath = linkTo(`${X}/link-to-y`, Y);
    const v = await previewVerdictForRequest(
      req(X, 'link-to-y', 'secret.txt'),
      OPEN,
      file,
      realPath,
    );
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
  });

  it('refuses a decoded segment that climbs out of X into sibling root Y', async () => {
    // The parser now refuses `..%2Fy%2Fsecret.txt` outright; this pins the second layer, where
    // path.join would resolve it into /work/y — inside an open root, just not the token's.
    const v = await previewVerdictForRequest(req(X, '../y/secret.txt'), OPEN, file, identity);
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
  });

  it('still serves a link inside X that resolves elsewhere inside X', async () => {
    const realPath = linkTo(`${X}/alias`, `${X}/docs`);
    const v = await previewVerdictForRequest(req(X, 'alias', 'a.html'), OPEN, file, realPath);
    expect(v).toMatchObject({ ok: true, path: `${X}/docs/a.html` });
  });

  it('serves a file of a nested root under whichever of the two tokens asked', async () => {
    const inner = `${X}/inner`;
    const open = [X, inner];
    expect(
      (await previewVerdictForRequest(req(X, 'inner', 'a.html'), open, file, identity)).ok,
    ).toBe(true);
    expect((await previewVerdictForRequest(req(inner, 'a.html'), open, file, identity)).ok).toBe(
      true,
    );
  });

  it('refuses a token whose root is no longer open, even when an open root contains it', async () => {
    const closed = `${X}/closed`;
    const v = await previewVerdictForRequest(req(closed, 'a.html'), [X], file, identity);
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
  });
});

describe('previewTargetForPath — the precheck names a root the handler will serve', () => {
  it('refuses a path inside X that resolves into open root Y rather than re-homing it', async () => {
    const realPath = linkTo(`${X}/link-to-y`, Y);
    const t = await previewTargetForPath(`${X}/link-to-y/page.html`, OPEN, file, realPath);
    expect(t).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
  });

  it('answers with the root, and the handler agrees for that root token', async () => {
    const t = await previewTargetForPath(`${Y}/page.html`, OPEN, file, identity);
    expect(t).toMatchObject({ ok: true, root: Y, path: `${Y}/page.html` });
    expect((await previewVerdictForRequest(req(Y, 'page.html'), OPEN, file, identity)).ok).toBe(
      true,
    );
  });

  it('names the deepest open root, whatever order the roots are listed in', async () => {
    const inner = `${X}/inner`;
    for (const open of [
      [X, inner],
      [inner, X],
    ]) {
      const t = await previewTargetForPath(`${inner}/a.html`, open, file, identity);
      expect(t).toMatchObject({ ok: true, root: inner, path: `${inner}/a.html` });
    }
  });

  it('falls back to the enclosing root when the deepest one refuses on its own', async () => {
    const inner = `${X}/inner`;
    // Resolves out of `inner` but stays inside X: only X may serve it.
    const realPath = linkTo(`${inner}/up`, `${X}/shared`);
    for (const open of [
      [X, inner],
      [inner, X],
    ]) {
      const t = await previewTargetForPath(`${inner}/up/a.html`, open, file, realPath);
      expect(t).toMatchObject({ ok: true, root: X, path: `${X}/shared/a.html` });
    }
  });

  it('refuses a path outside every open root', async () => {
    const t = await previewTargetForPath('/etc/passwd', OPEN, file, identity);
    expect(t).toMatchObject({
      ok: false,
      reason: 'blocked',
      detail: 'Outside the open workspace.',
    });
  });

  it('reports the refusal of the containing root, not a generic one', async () => {
    const t = await previewTargetForPath(
      `${X}/big.html`,
      OPEN,
      async () => ({ kind: 'missing' }),
      identity,
    );
    expect(t).toMatchObject({ ok: false, reason: 'missing' });
  });
});

describe('previewVerdictForRequest — against the real filesystem', () => {
  let base: string;
  let rx: string;
  let ry: string;

  beforeAll(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-origin-')));
    rx = path.join(base, 'x');
    ry = path.join(base, 'y');
    fs.mkdirSync(rx);
    fs.mkdirSync(ry);
    fs.writeFileSync(path.join(ry, 'secret.txt'), 'y-only');
    fs.writeFileSync(path.join(rx, 'page.html'), '<p>x</p>');
    // A junction on win32 (no admin needed); the type is ignored elsewhere and a symlink is made.
    fs.symlinkSync(ry, path.join(rx, 'ylink'), 'junction');
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("serves X's own file under X's token and Y's file under Y's token", async () => {
    const open = [rx, ry];
    expect(
      (await previewVerdictForRequest(req(rx, 'page.html'), open, previewStat, realLeaf)).ok,
    ).toBe(true);
    expect(
      (await previewVerdictForRequest(req(ry, 'secret.txt'), open, previewStat, realLeaf)).ok,
    ).toBe(true);
  });

  it('serves the file the path names, ignoring any query', async () => {
    const open = [rx, ry];
    for (const suffix of ['?x=1', '?a/../../b']) {
      const parsed = parsePreviewUrl(
        `${buildPreviewUrl(rootTokenFor(rx), ['page.html'])}${suffix}`,
      );
      if (!parsed) throw new Error(`did not parse with ${suffix}`);
      const v = await previewVerdictForRequest(parsed, open, previewStat, realLeaf);
      expect(v).toMatchObject({ ok: true, path: path.join(rx, 'page.html') });
    }
  });

  it("refuses Y's file reached through a directory link inside X", async () => {
    const v = await previewVerdictForRequest(
      req(rx, 'ylink', 'secret.txt'),
      [rx, ry],
      previewStat,
      realLeaf,
    );
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
    const precheck = await previewTargetForPath(
      path.join(rx, 'ylink', 'secret.txt'),
      [rx, ry],
      previewStat,
      realLeaf,
    );
    expect(precheck).toMatchObject({ ok: false, reason: 'blocked' });
  });
});
