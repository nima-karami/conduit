/**
 * The engine runs the language servers for this computer's windows (plan 2026-12-22-one-network, lane C). With a
 * stand-in for gopls:
 *   - nothing starts in a folder that isn't trusted, and trusting it starts one below the engine;
 *   - an edit reaches it, and it answers from the edited text;
 *   - after the engine restarted, the document is open there again with that text, without a click;
 *   - a page reload closes what the old page had open;
 *   - quitting the app ends it.
 * On Windows a language server has to be an .exe, which the stand-in isn't: go-lsp covers trust, answers and quitting.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { openDoc } from '../../goto-matrix.mjs';
import {
  assert,
  closeApp,
  finishScenario,
  openSession,
  phase,
  REPO,
  removeDir,
  runScenario,
} from '../../harness.mjs';
import { until } from '../../helpers/conduit-mcp-helpers.mjs';
import { enginePid, restartEngine } from '../../helpers/engine-process.mjs';
import {
  lsp,
  recordTree,
  survivorsAfter,
  trustViaHost,
  waitServerState,
} from '../../helpers/lsp-fixture.mjs';
import { evaluateMain } from '../../main-process-patch.mjs';

if (process.platform === 'win32') {
  console.log('[lsp-engine-restart] SKIP — the stand-in for gopls is a script');
  await finishScenario(0);
}
const dir = mkdtempSync(join(tmpdir(), 'conduit-stub-gopls-'));
const bin = join(dir, 'bin');
const project = join(dir, 'project');
const main = join(project, 'main.go');
mkdirSync(bin);
mkdirSync(project);
writeFileSync(main, 'package main\n');
writeFileSync(join(project, 'go.mod'), 'module stub\n');
const stub = readFileSync(join(REPO, 'test/e2e/fixtures/stub-gopls.cjs'), 'utf8');
const buildInput = 'configured-for-this-project';
const probeFile = join(dir, 'language-server-env.json');
const probe = `require('node:fs').writeFileSync(${JSON.stringify(probeFile)}, JSON.stringify({
  buildInput: process.env.WB_LSP_BUILD_INPUT,
  appInternal: process.env.CONDUIT_WB_LSP_INTERNAL !== undefined,
}));`;
writeFileSync(join(bin, 'gopls'), `#!${process.execPath}\n${probe}\n${stub}`);
chmodSync(join(bin, 'gopls'), 0o755);

const EDITED = 'package edited\n';
const told = () => {
  const file = join(bin, 'gopls.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
};
const started = () => told().filter((r) => r.did === 'start');
let requests = 0;
const hover = (page, version) =>
  lsp(page, {
    type: 'lsp:request',
    requestId: `stub-${++requests}`,
    path: main,
    version,
    op: 'hover',
    line: 1,
    character: 1,
  });
/** An answer counts only for the version of the text that the window has. */
const answersWith = (page, version, text) =>
  until(
    async () => JSON.stringify(await hover(page, version)).includes(`stub: ${text.trim()}`),
    15_000,
  );

await runScenario(
  'lsp-engine-restart',
  async ({ app, page, userDataDir, log }) => {
    phase('a folder that is not trusted');
    const sid = await openSession(page, { path: project });
    await openDoc(app, page, sid, main);
    await waitServerState(page, 'go', 'restricted', log);
    assert(started().length === 0, 'a server started in a folder that is not trusted');

    phase('trusted');
    await trustViaHost(page, main, 'go', log);
    const first = await waitServerState(page, 'go', 'ready', log);
    const below = recordTree(await enginePid(userDataDir)).map((p) => p.pid);
    assert(below.includes(first.pid), `${first.pid} does not run below the engine`);
    assert(await answersWith(page, 1, 'package main'), 'no answer from the server');
    const launchInput = await evaluateMain(app, () => process.env.WB_LSP_BUILD_INPUT);
    assert(
      launchInput === buildInput,
      'the direct Desktop launch did not receive the fixture value',
    );
    const checkEnvironment = () => {
      const env = JSON.parse(readFileSync(probeFile, 'utf8'));
      assert(
        env.buildInput === launchInput,
        'the language server did not receive the Desktop build input',
      );
      assert(env.appInternal === false, 'the language server received internal Conduit variables');
    };
    checkEnvironment();

    phase('an edit');
    await page.evaluate((text) => {
      const editor = window.monaco.editor.getEditors().find((e) => e.getModel());
      editor.getModel().setValue(text);
    }, EDITED);
    assert(await answersWith(page, 2, EDITED), 'the edit never reached the server');

    phase('the engine restarts');
    const before = recordTree(first.pid);
    await restartEngine(userDataDir);
    const left = await survivorsAfter(before, 10_000);
    assert(left.length === 0, `outlived its engine: ${JSON.stringify(left)}`);
    assert(await until(() => started().length === 2, 60_000), 'no server after the restart');
    const [, { pid }] = started();
    const reopened = () => told().find((r) => r.pid === pid && r.did === 'open');
    assert(
      await until(() => reopened() !== undefined, 15_000),
      'the document was not opened again',
    );
    assert(reopened().text === EDITED, `opened with ${JSON.stringify(reopened().text)}`);
    assert(await answersWith(page, 2, EDITED), 'no answer after the restart');
    checkEnvironment();

    phase('the page reloads');
    await page.reload();
    await page.waitForFunction(() => !!window.agentDeck, null, { timeout: 20_000 });
    const closed = () => told().some((r) => r.pid === pid && r.did === 'close');
    assert(await until(closed, 30_000), 'the old page kept its document open');

    phase('quit');
    const tree = started().flatMap((r) => recordTree(r.pid));
    await closeApp(app, page);
    const alive = await survivorsAfter(tree, 10_000);
    assert(alive.length === 0, `alive after quit: ${JSON.stringify(alive)}`);
    await removeDir(dir);
  },
  {
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      WB_LSP_BUILD_INPUT: buildInput,
      CONDUIT_WB_LSP_INTERNAL: 'test-only',
    },
  },
);
