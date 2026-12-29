import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn } from '@conduit/node-support/start-process';
import type { MachineCalls, RunningUpdate } from '@conduit/workspace/contracts/machine-settings';
import { SERVER_PROTOCOL_GENERATION } from '@conduit/workspace/contracts/server-protocol';
import { versionOrder } from '@conduit/workspace/contracts/version-order';
import { version } from '../../../package.json';
import { currentUpdate } from './update-state';

type Update = MachineCalls['update'];
export function createUpdate(o: { form: 'full' | 'lite'; desktop?: Update; lite: Update }): Update {
  return async (requested) => {
    const update = o.form === 'full' ? o.desktop : o.lite;
    return update ? update(requested) : { ok: false, error: 'machine_needs_update' };
  };
}
export function liteUpdate(offer: () => { version: string; sha256: string } | null) {
  let installing: RunningUpdate | undefined;
  const running = () => installing ?? currentUpdate(process.env.CONDUIT_LITE_RELEASE);
  const install: Update = async (requested) => {
    const active = running();
    if (active) return { ok: true, value: active };
    const release = offer();
    const root = process.env.CONDUIT_LITE_RELEASE;
    const origin = process.env.CONDUIT_CLOUD_ORIGIN;
    const command = process.env.CONDUIT_LITE_COMMAND;
    if (
      !root ||
      !origin ||
      !command ||
      !release ||
      requested !== release.version ||
      !/^\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?$/.test(requested) ||
      !/^[a-f0-9]{64}$/.test(release.sha256)
    )
      return { ok: false, error: 'invalid' };
    const generation = SERVER_PROTOCOL_GENERATION;
    if (versionOrder({ generation, version: requested }, { generation, version }) !== 'appNewer')
      return { ok: false, error: 'stale' };
    // The worker records the installer exit status even after the engine restarts.
    installing = { version: requested, since: Date.now() };
    try {
      rmSync(join(root, '..', 'update-result.json'), { force: true });
      const child = spawn(
        process.execPath,
        [join(root, 'update-worker.js'), requested, release.sha256, origin],
        {
          cwd: root,
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            CONDUIT_LITE_PREFIX: dirname(dirname(command)),
            CONDUIT_LITE_UPDATING: '1',
            CONDUIT_LITE_SINCE: String(installing.since),
          },
        },
      );
      child.once('exit', () => {
        installing = undefined;
      });
      await once(child, 'spawn');
      child.unref();
      return { ok: true, value: undefined };
    } catch {
      installing = undefined;
      return { ok: false, error: 'machine_needs_update' };
    }
  };
  return Object.assign(install, { running });
}

// Only the worker's exit code and the attempted version cross the restart.
export function failedUpdate(release: string | undefined, current: string) {
  if (!release) return undefined;
  try {
    const result = JSON.parse(readFileSync(join(release, '..', 'update-result.json'), 'utf8'));
    if (
      !Number.isInteger(result.status) ||
      result.status === 0 ||
      typeof result.version !== 'string' ||
      !/^\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?$/.test(result.version) ||
      result.version.length > 64
    )
      return undefined;
    const generation = SERVER_PROTOCOL_GENERATION;
    if (
      versionOrder({ generation, version: result.version }, { generation, version: current }) ===
      'appNewer'
    )
      return {
        version: result.version as string,
        ...(result.status === 78 ? { reason: 'repair_required' as const } : {}),
      };
  } catch {
    return undefined;
  }
  return undefined;
}
