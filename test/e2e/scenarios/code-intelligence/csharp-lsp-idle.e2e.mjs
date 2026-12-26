/**
 * B4 (docs/specs/archive/2026-10-08-language-support.md §7): once the last .cs tab closes, csharp-ls and
 * every descendant (MSBuild build hosts) stop within IDLE_GRACE_MS + 10 s. Split from csharp-lsp
 * because the idle wait and the server load don't both fit one 200 s scenario deadline.
 *
 * Needs csharp-ls and a .NET 10 SDK: `dotnet tool install --global csharp-ls`.
 * Run: node test/e2e/run-smoke.mjs csharp-lsp-idle   (needs `npm run build` first)
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeAllDocs, openDoc } from '../../goto-matrix.mjs';
import { assert, openSession, runScenario } from '../../harness.mjs';
import {
  csharpLsInstalled,
  GREET_CALL,
  READY_CEILING_MS,
  restoreFixture,
  writeCsharpFixture,
} from '../../helpers/csharp-fixture.mjs';
import {
  recordTree,
  survivorsAfter,
  trustViaHost,
  waitDefinition,
  waitServerState,
} from '../../helpers/lsp-fixture.mjs';

/** electron/lsp-manager.ts IDLE_GRACE_MS, plus the AC's 10 s. */
const STOP_CEILING_MS = 60_000 + 10_000;

runScenario('csharp-lsp-idle', async ({ app, page, log }) => {
  assert(
    csharpLsInstalled(),
    'csharp-lsp-idle e2e needs csharp-ls: dotnet tool install --global csharp-ls',
  );
  const dir = mkdtempSync(join(tmpdir(), 'conduit-cs-idle-'));
  const { program } = writeCsharpFixture(dir);
  restoreFixture(dir, log);
  const sid = await openSession(page, { path: dir });
  await trustViaHost(page, program, 'csharp', log);

  await openDoc(app, page, sid, program);
  const live = await waitServerState(page, 'csharp', 'ready', log, READY_CEILING_MS);
  // Only an answered definition proves the project is loaded — the point at which MSBuild build
  // hosts exist — so the tree is taken after it, and must hold more than csharp-ls itself.
  await waitDefinition(page, program, GREET_CALL.line, GREET_CALL.character, log, 90_000);
  const tree = recordTree(live.pid);
  log(`csharp-ls tree: ${tree.map((p) => `${p.name}:${p.pid}`).join(', ')}`);
  assert(
    tree.length > 1,
    `csharp-ls has no descendants after loading the project: ${JSON.stringify(tree)}`,
  );

  await page.evaluate((serverKey) => {
    window.__csharpStopped = false;
    window.agentDeck.subscribe((message) => {
      if (
        message.type === 'lsp:status' &&
        message.status.serverKey === serverKey &&
        message.status.state === 'stopped'
      ) {
        window.__csharpStopped = true;
      }
    });
  }, live.serverKey);
  await closeAllDocs(page);
  const t0 = Date.now();
  await page.waitForFunction(() => window.__csharpStopped, null, { timeout: STOP_CEILING_MS });
  const stoppedAfter = (Date.now() - t0) / 1000;
  log(`csharp server released after ${stoppedAfter.toFixed(1)}s`);
  const left = await survivorsAfter(tree, 5_000);
  assert(left.length === 0, `csharp-ls tree alive after the idle stop: ${JSON.stringify(left)}`);
  log('B4 idle stop: csharp-ls and its descendants gone after the last .cs tab closed ✓');
});
