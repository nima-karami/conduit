import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { HostPlatform, SearchContext } from '@conduit/workspace/lsp-binary';
import { execFileBounded } from './exec-bounded';
import { defaultTreeKillDeps } from './process-tree';

export const hostPlatformOf = (platform: NodeJS.Platform): HostPlatform =>
  platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux';

/** How the host finds language servers on this machine; the LSP e2e prechecks bundle this too. */
export function createLspSearchContext(
  platform: HostPlatform = hostPlatformOf(process.platform),
): SearchContext {
  return {
    env: process.env,
    platform,
    homedir: os.homedir(),
    tmpdir: os.tmpdir(),
    isFile: (p) =>
      fs.promises.stat(p).then(
        (st) => st.isFile(),
        () => false,
      ),
    realpath: (p) => fs.promises.realpath(p),
    execFile: (file, args, o) =>
      execFileBounded(file, args, o, {
        spawn: (f, a, so) => spawn(f, a, so),
        tree: defaultTreeKillDeps(),
      }),
  };
}
