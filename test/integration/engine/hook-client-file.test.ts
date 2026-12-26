import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionStartCommand } from '../../../apps/engine/agents/claude-hook-settings';
import {
  agentRuntimePaths,
  type HookClientFs,
  refreshAgentRuntime,
} from '../../../apps/engine/mcp/hook-client-file';
import { atomicWriteFileSync } from '../../../packages/workspace/atomic-write';
import { tempRoots } from '../../helpers/temp-roots';

const roots = tempRoots('conduit-runtime-');
afterEach(() => roots.cleanup());

const io: HookClientFs = {
  read: (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null),
  writeAtomic: atomicWriteFileSync,
  mkdir: (dir) => fs.mkdirSync(dir, { recursive: true }),
};

describe('refreshAgentRuntime', () => {
  it('refreshes the hook and guide at stable paths and safely handles missing files', () => {
    const sourceDir = roots.root();
    const userData = path.join(roots.root(), "agent's data");
    const hook = path.join(sourceDir, 'conduit-hook.cjs');
    const guide = path.join(sourceDir, 'conduit-guide.md');
    fs.writeFileSync(hook, 'console.log("first");');
    fs.writeFileSync(guide, 'first guide');
    const first = agentRuntimePaths(userData);
    const args = { sourceDir, paths: first, execPath: process.execPath, fs: io, warn: vi.fn() };
    expect(refreshAgentRuntime(args)).toBe(true);
    fs.writeFileSync(hook, 'console.log("second");');
    fs.writeFileSync(guide, 'second guide');
    expect(refreshAgentRuntime(args)).toBe(true);
    expect(fs.readFileSync(first.guide, 'utf8')).toBe('second guide');
    expect(fs.readFileSync(first.hook, 'utf8')).toBe('console.log("second");');

    if (process.platform !== 'win32') {
      const run = () =>
        execFileSync('/bin/sh', ['-c', sessionStartCommand(first.launcher, 'claude')], {
          encoding: 'utf8',
        });
      expect(run()).toBe('second\n');
      fs.unlinkSync(first.hook);
      expect(run()).toBe('');
      fs.unlinkSync(first.launcher);
      expect(run()).toBe('');
    }
  });

  it('reports missing runtime resources', () => {
    const warn = vi.fn();
    expect(
      refreshAgentRuntime({
        sourceDir: roots.root(),
        paths: agentRuntimePaths(roots.root()),
        execPath: process.execPath,
        fs: io,
        warn,
      }),
    ).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
