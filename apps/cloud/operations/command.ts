import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { restoreBackup } from './backup';
import { requestBackup } from './control';

async function run() {
  const [command, path, ...rest] = process.argv.slice(2);
  if (!path || rest.length || !['backup', 'forget', 'restore'].includes(command))
    throw Error(
      'Usage: conduit-cloud backup <dir>, conduit-cloud forget <dir> or conduit-cloud restore <dir>',
    );
  const { data, removalLog } = JSON.parse(await readFile('/etc/conduit/server.json', 'utf8'));
  if (command === 'backup' || command === 'forget')
    await requestBackup(data, resolve(path), command);
  else {
    const { applied, skipped } = await restoreBackup(resolve(path), data, removalLog);
    console.log(`Unresolved changes: applied ${applied} removals, skipped ${skipped} additions.`);
  }
}
void run().catch(() => {
  console.error(
    'Cloud operation failed. Check the server, configuration and directory permissions. Restore requires a new data directory.',
  );
  process.exitCode = 1;
});
