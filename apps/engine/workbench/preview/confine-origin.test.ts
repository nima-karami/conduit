import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPreviewUrl, parsePreviewUrl } from '../../../../packages/workspace/preview-url';
import {
  createPreviewTokens,
  type PreviewStat,
  previewRealPath,
  previewStat,
  previewTargetForPath as targetForPath,
  previewVerdictForRequest as verdictForRequest,
} from './confine';

// One origin per root (ADR 0005 §1) only holds if a request under root X's token can never be
// answered with a file of another open root Y. POSIX-shaped fixtures, as in confine.test.ts.
const X = '/work/x';
const Y = '/work/y';
const OPEN = [X, Y];

// The fixture roots do not exist, so only a real one is resolved.
const tokens = createPreviewTokens(Buffer.alloc(32, 1), async (root) =>
  root.startsWith('/work/') ? root : fs.promises.realpath(root),
);
async function rootTokenFor(root: string) {
  const granted = await tokens.grant(root);
  if (!granted) throw new Error(`no token for ${root}`);
  return granted.token;
}
const previewTargetForPath = (
  ...args: Parameters<typeof targetForPath> extends [unknown, ...infer Rest] ? Rest : never
) => targetForPath(tokens, ...args);
const previewVerdictForRequest = (
  ...args: Parameters<typeof verdictForRequest> extends [unknown, ...infer Rest] ? Rest : never
) => verdictForRequest(tokens, ...args);
const file = async (): Promise<PreviewStat> => ({ kind: 'file', size: 10 });
const identity = async (p: string) => p;
// path.join on win32 yields backslashes; normalise so one fake serves both platforms.
const linkTo = (from: string, to: string) => async (p: string) =>
  p.replace(/\\/g, '/').replace(from, to);
const req = async (root: string, ...segments: string[]) => ({
  token: await rootTokenFor(root),
  segments,
});

it('uses a hexadecimal alphabet that cannot overlap a Desktop remote alias', async () => {
  for (const root of OPEN) expect(await rootTokenFor(root)).toMatch(/^[0-9a-f]{32}$/);
});

describe('previewVerdictForRequest — a token answers only for its own root', () => {
  it('refuses a link inside X whose real path is a file of open root Y', async () => {
    const realPath = linkTo(`${X}/link-to-y`, Y);
    const v = await previewVerdictForRequest(
      await req(X, 'link-to-y', 'secret.txt'),
      OPEN,
      file,
      realPath,
    );
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
  });

  it('refuses a decoded segment that climbs out of X into sibling root Y', async () => {
    // The parser now refuses `..%2Fy%2Fsecret.txt` outright; this pins the second layer, where
    // path.join would resolve it into /work/y — inside an open root, just not the token's.
    const v = await previewVerdictForRequest(await req(X, '../y/secret.txt'), OPEN, file, identity);
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
  });

  it('still serves a link inside X that resolves elsewhere inside X', async () => {
    const realPath = linkTo(`${X}/alias`, `${X}/docs`);
    const v = await previewVerdictForRequest(await req(X, 'alias', 'a.html'), OPEN, file, realPath);
    expect(v).toMatchObject({ ok: true, path: `${X}/docs/a.html` });
  });

  it('serves a file of a nested root under whichever of the two tokens asked', async () => {
    const inner = `${X}/inner`;
    const open = [X, inner];
    expect(
      (await previewVerdictForRequest(await req(X, 'inner', 'a.html'), open, file, identity)).ok,
    ).toBe(true);
    expect(
      (await previewVerdictForRequest(await req(inner, 'a.html'), open, file, identity)).ok,
    ).toBe(true);
  });

  it('refuses a token whose root is no longer open, even when an open root contains it', async () => {
    const closed = `${X}/closed`;
    const v = await previewVerdictForRequest(await req(closed, 'a.html'), [X], file, identity);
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
    expect(
      (await previewVerdictForRequest(await req(Y, 'page.html'), OPEN, file, identity)).ok,
    ).toBe(true);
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
      (
        await previewVerdictForRequest(
          await req(rx, 'page.html'),
          open,
          previewStat,
          previewRealPath,
        )
      ).ok,
    ).toBe(true);
    expect(
      (
        await previewVerdictForRequest(
          await req(ry, 'secret.txt'),
          open,
          previewStat,
          previewRealPath,
        )
      ).ok,
    ).toBe(true);
  });

  it('serves the file the path names, ignoring any query', async () => {
    const open = [rx, ry];
    for (const suffix of ['?x=1', '?a/../../b']) {
      const parsed = parsePreviewUrl(
        `${buildPreviewUrl(await rootTokenFor(rx), ['page.html'])}${suffix}`,
      );
      if (!parsed) throw new Error(`did not parse with ${suffix}`);
      const v = await previewVerdictForRequest(parsed, open, previewStat, previewRealPath);
      expect(v).toMatchObject({ ok: true, path: path.join(rx, 'page.html') });
    }
  });

  it("refuses Y's file reached through a directory link inside X", async () => {
    const v = await previewVerdictForRequest(
      await req(rx, 'ylink', 'secret.txt'),
      [rx, ry],
      previewStat,
      previewRealPath,
    );
    expect(v).toMatchObject({ ok: false, reason: 'blocked', status: 404 });
    const precheck = await previewTargetForPath(
      path.join(rx, 'ylink', 'secret.txt'),
      [rx, ry],
      previewStat,
      previewRealPath,
    );
    expect(precheck).toMatchObject({ ok: false, reason: 'blocked' });
  });
});

describe('a root that is itself a link', () => {
  let base: string;
  const at = (...parts: string[]) => path.join(base, ...parts);
  const link = (to: string, from: string) => fs.symlinkSync(at(to), at(from), 'junction');

  beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-linked-')));
    for (const dir of ['one', 'one-evil', 'two']) {
      fs.mkdirSync(at(dir));
      fs.writeFileSync(at(dir, 'page.html'), dir);
    }
    link('one', 'root');
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  const ask = async (address: Awaited<ReturnType<typeof req>>, open = [at('root')], by = tokens) =>
    verdictForRequest(by, address, open, previewStat, previewRealPath);
  const precheck = (file: string, open = [at('root')]) =>
    previewTargetForPath(file, open, previewStat, previewRealPath);
  const refused = { ok: false, reason: 'blocked', status: 404 };

  it('serves its own files, and the precheck names an address the handler serves', async () => {
    const target = await precheck(at('root', 'page.html'));
    expect(target).toMatchObject({ ok: true, root: at('root'), path: at('one', 'page.html') });
    if (!target.ok) throw new Error('refused');
    const segments = path.relative(target.real, target.path).split(path.sep);
    expect(await ask({ token: target.token, segments })).toMatchObject({
      ok: true,
      path: at('one', 'page.html'),
    });
  });

  it('refuses a link inside it that leads outside', async () => {
    link('two', 'one/out');
    expect(await ask(await req(at('root'), 'out', 'page.html'))).toMatchObject(refused);
    expect(await precheck(at('root', 'out', 'page.html'))).toMatchObject(refused);
  });

  it('refuses a sibling whose name starts the same, by path and through a link', async () => {
    link('one-evil', 'one/evil');
    expect(await ask(await req(at('root'), 'evil', 'page.html'))).toMatchObject(refused);
    expect(await ask(await req(at('root'), '../one-evil/page.html'))).toMatchObject(refused);
    expect(await precheck(at('root-evil', 'page.html'))).toMatchObject(refused);
  });

  it('refuses to climb out, even back into the folder it leads to', async () => {
    expect(await ask(await req(at('root'), '..', 'two', 'page.html'))).toMatchObject(refused);
    // Its real path is inside, so only the check of the name refuses this one.
    expect(await ask(await req(at('root'), '..', 'one', 'page.html'))).toMatchObject(refused);
    expect(await precheck(at('one', 'page.html'))).toMatchObject(refused);
  });

  it('serves nothing more under a token whose root was pointed elsewhere since', async () => {
    const before = await req(at('root'), 'page.html');
    expect(await ask(before)).toMatchObject({ ok: true });
    fs.rmSync(at('root'));
    link('two', 'root');
    expect(await ask(before)).toMatchObject(refused);
    const restarted = createPreviewTokens(Buffer.alloc(32, 1));
    expect(await ask(before, [at('root')], restarted)).toMatchObject({ ok: false, status: 404 });

    const after = await req(at('root'), 'page.html');
    expect(after.token).not.toBe(before.token);
    expect(await ask(after)).toMatchObject({ ok: true, path: at('two', 'page.html') });
    // The first token stays with the first folder.
    expect(await ask(before)).toMatchObject(refused);
  });

  it('keeps two tokens apart whose roots link into each other', async () => {
    link('two', 'other');
    link('two', 'one/to-two');
    link('one', 'two/to-one');
    const open = [at('root'), at('other')];
    expect(await ask(await req(at('root'), 'to-two', 'page.html'), open)).toMatchObject(refused);
    expect(await ask(await req(at('other'), 'to-one', 'page.html'), open)).toMatchObject(refused);
    expect(await ask(await req(at('root'), 'page.html'), open)).toMatchObject({
      path: at('one', 'page.html'),
    });
    expect(await ask(await req(at('other'), 'page.html'), open)).toMatchObject({
      path: at('two', 'page.html'),
    });
  });

  it.each(['EACCES', 'EIO'])(
    'refuses a file whose real location is not confirmed (%s)',
    async (code) => {
      link('two', 'one/out');
      const { realpath } = fs.promises;
      const spy = vi.spyOn(fs.promises, 'realpath').mockImplementation((async (p: string) => {
        if (p.includes(`${path.sep}out`)) throw Object.assign(new Error(code), { code });
        return realpath(p);
      }) as typeof realpath);
      try {
        for (const root of [at('root'), at('one')]) {
          const verdict = await ask(await req(root, 'out', 'page.html'), [root]);
          expect(verdict).toMatchObject({ ok: false, reason: 'unreadable', status: 500 });
        }
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('answers the same for a missing file outside as for one that is there', async () => {
    link('two', 'one/out');
    for (const name of ['page.html', 'gone.html'])
      expect(await ask(await req(at('root'), 'out', name))).toMatchObject(refused);
  });

  it('refuses everything once the root leads nowhere', async () => {
    fs.rmSync(at('one'), { recursive: true });
    expect(await tokens.grant(at('root'))).toBeUndefined();
    expect(await precheck(at('root', 'page.html'))).toMatchObject(refused);
  });
});
