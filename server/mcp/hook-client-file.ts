import * as path from 'node:path';
import { quotePosixArg } from '../../src/claude-hook-settings';

export interface HookClientFs {
  read(p: string): Buffer | null;
  writeAtomic(p: string, data: Buffer): void;
  mkdir(p: string): void;
}

const HOOK = 'conduit-hook.cjs';
const GUIDE = 'conduit-guide.md';
const LAUNCHER = 'conduit-hook-launcher.sh';

export function agentRuntimePaths(userData: string) {
  const dir = path.join(userData, 'runtime', 'agent-setup');
  return {
    dir,
    launcher: path.join(dir, LAUNCHER),
    hook: path.join(dir, HOOK),
    guide: path.join(dir, GUIDE),
  };
}

export function refreshAgentRuntime(i: {
  sourceDir: string;
  paths: ReturnType<typeof agentRuntimePaths>;
  execPath: string;
  fs: HookClientFs;
  warn(message: string, data: Record<string, unknown>): void;
}): boolean {
  const { paths } = i;
  const hook = i.fs.read(path.join(i.sourceDir, HOOK));
  const guide = i.fs.read(path.join(i.sourceDir, GUIDE));
  if (!hook || !guide) {
    i.warn('agent runtime resources missing', { sourceDir: i.sourceDir });
    return false;
  }
  const exec = quotePosixArg(i.execPath);
  const script = quotePosixArg(paths.hook);
  const launcher = `if [ -x ${exec} ] && [ -f ${script} ]; then
  ELECTRON_RUN_AS_NODE=1 exec ${exec} ${script} "$@"
fi
`;
  try {
    i.fs.mkdir(paths.dir);
    i.fs.writeAtomic(paths.hook, hook);
    i.fs.writeAtomic(paths.guide, guide);
    i.fs.writeAtomic(paths.launcher, Buffer.from(launcher));
    return true;
  } catch (err) {
    i.warn('agent runtime refresh failed', { dir: paths.dir, err: String(err) });
    return false;
  }
}
