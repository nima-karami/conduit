import assert from 'node:assert/strict';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { prepareDownload, runDownloads } from '../../helpers/download-fixture.mjs';
import { twoEngineDirectory } from '../../helpers/two-engines.mjs';
import { webAccount, webCloud } from '../../helpers/web-account.mjs';

let code = 0;
try {
  await twoEngineDirectory(
    'browser-file-download',
    async ({ cloud, peer, directory }) => {
      const fixture = await prepareDownload({ peer, directory });
      await webAccount(
        'browser-file-download',
        async ({ page, login }) => {
          await login();
          const devtools = await page.context().newCDPSession(page);
          await devtools.send('Page.setDownloadBehavior', {
            behavior: 'allow',
            downloadPath: fixture.destination,
          });
          phase(
            'download two files and type into the live browser terminal during the larger copy',
          );
          await runDownloads(page, fixture, async () => {
            const staged = () =>
              page.evaluate(async () => {
                const root = await navigator.storage.getDirectory();
                const dir = await root.getDirectoryHandle('conduit-downloads').catch(() => null);
                if (!dir) return false;
                for await (const name of dir.keys()) if (name) return true;
                return false;
              });
            assert(await pollUntil(staged, 30000), 'No download was staged');
          });
        },
        cloud,
      );
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
