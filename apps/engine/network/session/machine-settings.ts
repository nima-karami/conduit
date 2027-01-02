import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Principal } from '@conduit/protocol/network/access';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import {
  type MachineCalls,
  machineChange,
  machineSettings,
  machineSetUp,
  type RunningUpdate,
} from '@conduit/workspace/contracts/machine-settings';
import { z } from 'zod';

const saved = z.strictObject(machineSettings.shape).pick({ name: true, remoteAccess: true });
const invalid = { ok: false, error: 'invalid' } as const;
const refused = { ok: false, error: 'no_access' } as const;
const unsupported = { ok: false, error: 'machine_needs_update' } as const;
const updateRequest = z.strictObject({ version: z.string().min(1).max(64) });
const empty = z.strictObject({});
interface StartsWithComputer {
  get(): Promise<boolean | null>;
  set(on: boolean): Promise<void>;
}
interface Options {
  file: string;
  name: string;
  startsWithComputer: StartsWithComputer | null;
  update?: {
    offer(): string | null;
    running?(): RunningUpdate | undefined;
    failed?(): { version: string; reason?: 'repair_required' } | undefined;
    install: MachineCalls['update'];
  };
  setUp?(...args: [...Parameters<MachineCalls['setUp']>, who: Principal | 'local']): Setup;
  owner(): string | null;
  changed(): void;
}
type Setup = ReturnType<MachineCalls['setUp']>;
type Answer = Awaited<ReturnType<MachineCalls['settings' | 'update' | 'setUp']>>;
export function createMachineSettings(o: Options) {
  function load() {
    try {
      return saved.parse(JSON.parse(readFileSync(o.file, 'utf8')));
    } catch (error) {
      // Only a new profile defaults to enabled. A damaged file must not undo a previous opt-out.
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
      return { name: z.catch(saved.shape.name, 'Engine').parse(o.name), remoteAccess: missing };
    }
  }
  let value = load();
  let installing: RunningUpdate | undefined;
  const running = () => o.update?.running?.() ?? installing;
  let unsaved = false;
  function save(next: typeof value) {
    unsaved = true;
    mkdirSync(dirname(o.file), { recursive: true, mode: 0o700 });
    atomicWriteFileSync(o.file, JSON.stringify(next), undefined, { mode: 0o600, syncData: true });
    unsaved = false;
  }
  async function call(who: Principal | 'local', method: string, args: unknown[]): Promise<Answer> {
    if (
      who !== 'local' &&
      (who.via !== 'client' || who.person !== o.owner() || !value.remoteAccess)
    )
      return refused;
    try {
      if (method === 'machine.update') {
        const requested = updateRequest.shape.version.safeParse(args[0]);
        if (args.length !== 1 || !requested.success) return invalid;
        const active = running();
        if (active) return { ok: true, value: active };
        const offered = o.update?.offer();
        if (!o.update || !offered) return unsupported;
        if (offered !== requested.data) return { ok: false, error: 'stale' };
        installing = { version: offered, since: Date.now() };
        try {
          return await o.update.install(offered);
        } finally {
          installing = undefined;
        }
      }
      if (method === 'machine.setUp') {
        const request = machineSetUp.safeParse(args[0]);
        if (args.length !== 1 || !request.success) return invalid;
        return o.setUp ? await o.setUp(request.data, who) : unsupported;
      }
      if (method === 'machine.change') {
        const result = machineChange.safeParse(args[0]);
        if (args.length !== 1 || !result.success) return invalid;
        const change = result.data;
        if (change.set === 'startsWithComputer') {
          if (!o.startsWithComputer) return unsupported;
          await o.startsWithComputer.set(change.to);
        } else {
          if (change.set === 'remoteAccess' && change.to && who !== 'local') return refused;
          if (value[change.set] !== change.to || unsaved) {
            const next = saved.parse({ ...value, [change.set]: change.to });
            // Turning remote access off must not wait for the disk, nor stay on if that fails.
            const off = change.set === 'remoteAccess' && !change.to;
            if (!off) save(next);
            value = next;
            o.changed();
            if (off) save(next);
          }
        }
      } else if (method !== 'machine.settings' || args.length !== 0) return invalid;
      const startsWithComputer = o.startsWithComputer ? await o.startsWithComputer.get() : null;
      const version = o.update?.offer();
      const updating = running();
      const updateFailed = updating ? undefined : o.update?.failed?.();
      return {
        ok: true,
        value: {
          ...value,
          startsWithComputer,
          ...(updating ? { updating } : {}),
          ...(updateFailed ? { updateFailed } : {}),
          update: version ? { version } : null,
        },
      };
    } catch {
      return { ok: false, error: 'conflict' };
    }
  }
  return {
    read: () => ({ ...value }),
    agentName: () => value.name || o.name,
    call,
    handle(method: string, params: unknown) {
      if (method === 'machine.settings')
        return empty.safeParse(params).success
          ? call('local', method, [])
          : Promise.resolve(invalid);
      if (method === 'machine.update') {
        const request = updateRequest.safeParse(params);
        return request.success
          ? call('local', method, [request.data.version])
          : Promise.resolve(invalid);
      }
      if (method === 'machine.change' || method === 'machine.setUp')
        return call('local', method, [params]);
      return null;
    },
  };
}
