import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { build } from 'esbuild';
import {
  evaluateMain,
  finishScenario,
  launchElectron,
  phase,
  pollUntil,
  profileDir,
  REPO,
  shutdownApp,
} from '../../harness.mjs';

const dir = profileDir('remote-preview-gate');
const main = join(dir, 'preview-gate.cjs');
let app;
let code = 0;
try {
  await build({
    entryPoints: ['test/e2e/fixtures/remote-preview-gate.ts'],
    absWorkingDir: REPO,
    outfile: main,
    format: 'cjs',
    platform: 'node',
    bundle: true,
    external: ['electron'],
  });
  app = await launchElectron(
    {
      executablePath: createRequire(import.meta.url)('electron'),
      args: ['--user-data-dir=' + dir, main],
      cwd: REPO,
    },
    { settleOpen: false, webClient: true },
  );
  phase('authorize remote HTML, stylesheet, iframe, and fetch before protocol load');
  const fixture = await evaluateMain(app, async () => {
    const { remoteUrl, localUrl, remoteId, localId, redirectedUrl } =
      await globalThis.remotePreviewGate;
    return { remoteUrl, localUrl, remoteId, localId, redirectedUrl };
  });
  const loadedGuest = await pollUntil(
    () =>
      evaluateMain(
        app,
        ({ webContents }, id) =>
          webContents
            .fromId(id)
            ?.executeJavaScript('document.body?.dataset.checked === "yes"')
            .catch(() => false),
        fixture.remoteId,
      ),
    15000,
  );
  const before = await evaluateMain(app, async () => {
    const { trace, hits } = await globalThis.remotePreviewGate;
    return { trace, hits: hits() };
  });
  assert(loadedGuest, 'The remote guest did not finish its requests: ' + JSON.stringify(before));
  const origin = fixture.remoteUrl.replace(/\/index\.html$/, '');
  for (const [path, kind] of [
    ['index.html', 'mainFrame'],
    ['fixture.css', 'stylesheet'],
    ['frame.html', 'subFrame'],
    ['payload.txt', 'xhr'],
    ['hop', 'xhr'],
  ]) {
    const url = origin + '/' + path;
    const seen = before.trace.findIndex(
      (row) =>
        row.step === 'gate' &&
        row.url === url &&
        row.kind === kind &&
        row.guest === fixture.remoteId,
    );
    const loaded = before.trace.findIndex((row) => row.step === 'load' && row.url === url);
    assert(seen >= 0 && loaded > seen, 'Request gate did not precede load for ' + path);
  }
  assert(before.trace.some((row) => row.step === 'gate' && row.url === fixture.redirectedUrl));
  assert(
    before.trace.some(
      (row) => row.step === 'gate' && row.kind === 'webSocket' && row.guest === fixture.remoteId,
    ),
  );
  assert.equal(before.hits, 0, 'A remote preview request reached the private fixture port');
  assert.equal(
    await evaluateMain(
      app,
      ({ webContents }, id) => webContents.fromId(id)?.getWebRTCIPHandlingPolicy(),
      fixture.remoteId,
    ),
    'disable_non_proxied_udp',
  );

  const unboundStatus = await evaluateMain(
    app,
    async ({ session }, url) => {
      const reply = await session.fromPartition('conduit-preview').fetch(url);
      return reply.status;
    },
    fixture.remoteUrl,
  );
  assert.equal(unboundStatus, 404, 'A request without a guest received the remote preview');

  phase('deny each guest the other guest’s origin');
  const denied = await evaluateMain(
    app,
    async ({ webContents }, input) => {
      const remote = webContents.fromId(input.remoteId);
      const local = webContents.fromId(input.localId);
      if (!remote || !local) throw Error('Expected both guests');
      await local.loadURL(input.remoteUrl).catch(() => {});
      const remoteInLocal = await local.executeJavaScript(
        'document.body?.dataset.conduitPreviewError ?? null',
      );
      await remote.loadURL(input.localUrl).catch(() => {});
      const localInRemote = await remote.executeJavaScript(
        'document.body?.dataset.conduitPreviewError ?? null',
      );
      return { remoteInLocal, localInRemote };
    },
    fixture,
  );
  assert.deepEqual(denied, { remoteInLocal: 'missing', localInRemote: 'missing' });
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  await shutdownApp(app);
}
await finishScenario(code);
