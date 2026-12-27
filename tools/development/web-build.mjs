/** What `npm run dev:web` builds once, in a process of its own so that the memory goes back. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { buildLibraryStyles } from '../build/browser-client.mjs';
import { serverShell } from '../build/esbuild.mjs';

const [clientDir, engineDir] = process.argv.slice(2);
await build({ ...serverShell, outdir: engineDir, logLevel: 'warning' });
execFileSync(
  process.execPath,
  ['tools/build/build-network.mjs', 'client', '--out', clientDir, '--without-app'],
  { stdio: 'inherit' },
);
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
await buildLibraryStyles({ version, out: clientDir });
