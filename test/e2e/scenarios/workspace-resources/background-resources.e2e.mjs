import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, evaluateMain, openSession, runScenario, shutdownApp } from '../../harness.mjs';
import { patchMain } from '../../main-process-patch.mjs';

runScenario('background-resources', async ({ app, page, log }) => {
  const root = mkdtempSync(join(tmpdir(), 'conduit-resources-'));
  const folder = root.replace(/\\/g, '/');
  const head = join(root, '.git', 'HEAD');
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    writeFileSync(join(root, 'seed.txt'), 'seed\n');
    git('add', '.');
    git('commit', '-qm', 'seed');
    await patchMain(
      app,
      (_electron, target) => {
        const fs = process.getBuiltinModule('fs');
        const cp = process.getBuiltinModule('child_process');
        const watch = fs.watch;
        const exec = cp.execFile;
        globalThis.__resources = { handles: 0, calls: 0, commands: [] };
        // Every watch on the repo or inside its git dir. The folder's recursive watch already covers
        // .git, so the tracker opens no git-dir watch of its own (multi-repo-tracking plan, Contracts).
        const key = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        fs.watch = function (file, ...args) {
          const watcher = watch.call(this, file, ...args);
          const k = key(file);
          // On Linux a recursive watch is a walk of non-recursive watches (CON-9): the root's own
          // watch is the handle, and the per-directory watches beneath it are not counted.
          const counts =
            process.platform === 'linux'
              ? k === key(target)
              : k === key(target) || k.startsWith(`${key(target)}/.git`);
          if (counts) {
            globalThis.__resources.handles++;
            watcher.once('close', () => globalThis.__resources.handles--);
          }
          return watcher;
        };
        cp.execFile = function (bin, args, options, ...rest) {
          if (bin === 'git' && String(options?.cwd).replace(/\\/g, '/') === target) {
            globalThis.__resources.calls++;
            globalThis.__resources.commands.push(args);
          }
          return exec.call(this, bin, args, options, ...rest);
        };
      },
      folder,
    );
    await evaluateMain(app, (_, root) => globalThis.__conduitHold.observe(root), folder);
    const counts = () =>
      evaluateMain(
        app,
        (_, root) => {
          const desktop = globalThis.__resources;
          if (desktop.calls || desktop.handles)
            throw Error('Desktop still runs Git or holds project watches');
          return globalThis.__conduitHold.counts(root);
        },
        folder,
      );
    const reset = () => evaluateMain(app, () => globalThis.__conduitHold.resetCounts());
    const ids = [];
    for (let i = 0; i < 8; i++) {
      ids.push(await openSession(page, { path: folder }));
      await evaluateMain(app, () => new Promise((resolve) => setTimeout(resolve, 500)));
    }
    await page.evaluate(
      (shown) => window.agentDeck.post({ type: 'visible', ids: shown }),
      [ids[6], ids[7]],
    );
    await evaluateMain(app, () => new Promise((resolve) => setTimeout(resolve, 1000)));
    const watched = await counts();
    assert(
      watched.direct + (process.platform === 'linux' ? 0 : watched.gitDir) === 1,
      'one shared watch for eight sessions, and no git-dir watch beside it',
    );
    await reset();
    writeFileSync(head, readFileSync(head, 'utf8'));
    await evaluateMain(app, () => new Promise((resolve) => setTimeout(resolve, 1000)));
    const calls = (await counts()).git;
    assert(
      calls > 0 && calls <= 8,
      `split-visible shared root refresh is bounded: ${calls} git commands`,
    );
    await page.evaluate(() => window.agentDeck.post({ type: 'visible', ids: [] }));
    await evaluateMain(app, () => new Promise((resolve) => setTimeout(resolve, 300)));
    await reset();
    writeFileSync(head, readFileSync(head, 'utf8'));
    await evaluateMain(app, () => new Promise((resolve) => setTimeout(resolve, 600)));
    assert(
      (await counts()).git === 0,
      `hidden sessions defer Git interrogation: ${JSON.stringify(await evaluateMain(app, () => globalThis.__resources.commands))}`,
    );
    const marker = `BACKGROUND_${Date.now()}`;
    await page.evaluate(
      ({ id, marker }) =>
        window.agentDeck.post({ type: 'term:input', sessionId: id, data: `echo ${marker}\r` }),
      { id: ids[0], marker },
    );
    await page.waitForFunction(
      ({ id, marker }) => window.__capBy?.[id]?.includes(marker),
      { id: ids[0], marker },
      { timeout: 10000 },
    );
    await page.evaluate((id) => window.agentDeck.post({ type: 'visible', ids: [id] }), ids[0]);
    await evaluateMain(app, () => new Promise((resolve) => setTimeout(resolve, 1000)));
    assert((await counts()).git > 0, 'returning to a hidden session refreshes Git');
    await page.evaluate(
      ([root, sessionId]) => {
        window.__resourceSearch = undefined;
        window.agentDeck.subscribe((m) => {
          if (m.type === 'contentSearchResults' && m.requestId === 98765)
            window.__resourceSearch = m;
        });
        window.agentDeck.post({
          type: 'contentSearch',
          sessionId,
          root,
          requestId: 98765,
          query: { text: 'se+d', regex: true, matchCase: false, wholeWord: false },
        });
      },
      [folder, ids[0]],
    );
    await page.waitForFunction(() => window.__resourceSearch !== undefined, null, {
      timeout: 10000,
    });
    const search = await page.evaluate(() => window.__resourceSearch);
    assert(
      !search.error && search.results.length > 0,
      'packaged regex worker returns file matches',
    );
    log(
      `eight sessions, one watch, ${calls} Git commands for shared split demand; background output and wake verified`,
    );
  } finally {
    // shutdownApp, not closeApp: a quit leaves the agents running in the fixture (F4), and their
    // cwd pins it against the delete below.
    await shutdownApp(app, page);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
