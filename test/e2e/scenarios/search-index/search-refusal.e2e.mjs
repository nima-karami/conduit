/**
 * The host refuses a search the renderer has no business asking for (search-scope review r1, the
 * guard; r2 SF4, this scenario): `contentSearch` and `searchFiles` for a root outside the
 * session, with no or an unknown `sessionId`, or with a scope that is not an index scope. The
 * renderer is never load-bearing, so the messages are posted raw over the bridge.
 *
 * Every refusal is answered with no results. A valid ask of each kind runs first and last, so a
 * refusal can't pass by the host finding nothing for anyone.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  closeApp,
  openSession,
  removeDir,
  runScenario,
  stopServer,
  tapBridge,
} from '../../harness.mjs';

const NEEDLE = 'REFUSAL_NEEDLE_7';
const REFUSED = 'Search refused';
const MALFORMED = "Couldn't search.";

const slash = (p) => p.replace(/\\/g, '/');

const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    windowsHide: true,
    stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });

const post = (page, msg) => page.evaluate((m) => window.agentDeck.post(m), msg);

async function contentReply(page, requestId) {
  try {
    await page.waitForFunction(
      (id) => window.__searchReplies.some((m) => m.requestId === id),
      requestId,
      { timeout: 15000 },
    );
  } catch (e) {
    if (e?.name !== 'TimeoutError') throw e;
    assert(false, `contentSearch ${requestId} got no reply at all`);
  }
  return page.evaluate((id) => window.__searchReplies.find((m) => m.requestId === id), requestId);
}

const fileReplies = (page) =>
  page.evaluate(() => window.__searchReplies.filter((m) => m.type === 'searchResults'));

runScenario('search-refusal', async ({ app, page, log }) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'conduit-search-refusal-')));
  const ws = join(root, 'ws');
  const other = join(root, 'other');
  try {
    mkdirSync(join(ws, 'src'), { recursive: true });
    writeFileSync(join(ws, 'src', 'a.ts'), `export const a = '${NEEDLE}';\n`);
    git(ws, 'init', '-q', '-b', 'main');
    git(ws, 'config', 'user.email', 'test@example.com');
    git(ws, 'config', 'user.name', 'Test');
    git(ws, 'config', 'commit.gpgsign', 'false');
    git(ws, 'add', '-A');
    git(ws, 'commit', '-qm', 'seed');
    mkdirSync(other);
    writeFileSync(join(other, 'secret.txt'), `${NEEDLE}\n`);

    const sid = await openSession(page, { path: slash(ws) });
    await tapBridge(page);
    await page.evaluate(() => {
      window.__searchReplies = [];
      window.agentDeck.subscribe((m) => {
        if (m.type === 'contentSearchResults' || m.type === 'searchResults')
          window.__searchReplies.push(m);
      });
    });
    const wsRoot = slash(ws);
    const query = { text: NEEDLE };

    await post(page, {
      type: 'contentSearch',
      sessionId: sid,
      requestId: 9001,
      root: wsRoot,
      query,
    });
    const ok = await contentReply(page, 9001);
    assert(
      !ok.error && ok.results.some((f) => f.rel === 'src/a.ts'),
      `a valid contentSearch answers with its hit (got ${JSON.stringify(ok)})`,
    );

    // A malformed ask is turned away before the search sees it, so it reads differently.
    const refusals = [
      ['a root outside the session', { sessionId: sid, root: slash(other) }, REFUSED],
      ['no sessionId', { root: wsRoot }, MALFORMED],
      ['an unknown sessionId', { sessionId: 'no-such-session', root: wsRoot }, REFUSED],
      ['a bad scope', { sessionId: sid, root: wsRoot, scope: 'bogus' }, MALFORMED],
    ];
    let requestId = 9100;
    for (const [what, fields, said] of refusals) {
      requestId += 1;
      await post(page, { type: 'contentSearch', requestId, query, ...fields });
      const r = await contentReply(page, requestId);
      assert(
        typeof r.error === 'string' && r.error.startsWith(said) && r.results.length === 0,
        `contentSearch with ${what} is refused with no results (got ${JSON.stringify(r)})`,
      );
    }
    log('contentSearch: outside root, no/unknown sessionId, bad scope all refused ✓');

    await post(page, { type: 'searchFiles', sessionId: sid, root: wsRoot, query: '' });
    await page.waitForFunction(
      () => window.__searchReplies.some((m) => m.type === 'searchResults'),
      null,
      { timeout: 15000 },
    );
    const before = (await fileReplies(page)).length;
    for (const [, fields] of refusals)
      await post(page, { type: 'searchFiles', query: '', ...fields });
    await post(page, { type: 'searchFiles', sessionId: sid, root: wsRoot, query: '', fresh: true });
    await page.waitForFunction(
      (n) => window.__searchReplies.filter((m) => m.type === 'searchResults').length >= n,
      before + refusals.length + 1,
      { timeout: 15000 },
    );
    const after = (await fileReplies(page)).slice(before);
    const found = after.filter((m) => m.results.length > 0);
    assert(
      after.length === refusals.length + 1 && found.length === 1 && found[0].root === wsRoot,
      `every ask is answered and only the closing valid one finds files (got ${JSON.stringify(
        after.map((m) => ({ root: m.root, n: m.results.length, error: m.error })),
      )})`,
    );
    log('searchFiles: the same four refused with no results ✓');
  } finally {
    await closeApp(app, page);
    // A quit leaves the sessions' shells running in hc (F4), their cwd pinning the fixture.
    await stopServer(app);
    await removeDir(root);
  }
});
