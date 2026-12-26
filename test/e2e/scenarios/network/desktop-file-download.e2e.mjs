import { readdirSync } from 'node:fs';
import { finishScenario, phase, pollUntil } from '../../harness.mjs';
import { prepareDownload, runDownloads } from '../../helpers/download-fixture.mjs';
import { twoEngines } from '../../helpers/two-engines.mjs';
import { webCloud } from '../../helpers/web-account.mjs';
import { patchMain } from '../../main-process-patch.mjs';

let code = 0;
try {
  await twoEngines(
    'desktop-file-download',
    async ({ app, page, peer, directory }) => {
      const fixture = await prepareDownload({ peer, directory });
      await patchMain(
        app,
        ({ dialog }, destination) => {
          dialog.showSaveDialog = async (_, options) => {
            const name = options.defaultPath;
            if (name.includes('/') || name.includes('\\'))
              throw Error('Expected a safe, unqualified filename');
            return { canceled: false, filePath: `${destination}/${name}` };
          };
        },
        fixture.destination,
      );
      phase('download two files and type into the live Desktop terminal during the larger copy');
      await runDownloads(page, fixture, async () => {
        if (
          !(await pollUntil(
            () =>
              readdirSync(fixture.destination).some((name) =>
                name.startsWith('.conduit-download-'),
              ),
            10000,
          ))
        )
          throw Error('Desktop did not stage the download');
      });
    },
    { createCloud: webCloud },
  );
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
