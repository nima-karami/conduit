import { lstatSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { MachineEntry } from '@conduit/protocol/network/directory';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { type LinksReplaced, linksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { z } from 'zod';

type Notice = NetworkResult<LinksReplaced | null>;
/** The file also says whose notice it is: undelivered messages are not for the next person who signs in here. */
export const storedLinks = z
  .strictObject(linksReplaced.shape)
  .extend({ person: z.string().optional() });
export type StoredLinks = z.infer<typeof storedLinks>;
const belongs = ({ person }: StoredLinks, asking: string | null) => !person || person === asking;
function shown({ person: _, ...notice }: StoredLinks): LinksReplaced {
  return notice;
}

/** What the old links left behind. The migration writes the file once; dismissing takes out of it. */
export function createLinksReplaced(file: string) {
  const dir = dirname(file);
  const unsafe = () => {
    const folder = lstatSync(dir, { throwIfNoEntry: false });
    return folder !== undefined && !folder.isDirectory();
  };
  let dismissed = false;
  function read(): NetworkResult<StoredLinks | null> {
    let text: string;
    try {
      if (unsafe())
        return {
          ok: true,
          value: dismissed
            ? null
            : { machines: [], people: [], rules: [], undelivered: [], unreadable: [basename(dir)] },
        };
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1) return { ok: false, error: 'invalid' };
      text = readFileSync(file, 'utf8');
    } catch (error) {
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
      return missing ? { ok: true, value: null } : { ok: false, error: 'invalid' };
    }
    try {
      return { ok: true, value: storedLinks.parse(JSON.parse(text)) };
    } catch {
      return { ok: false, error: 'invalid' };
    }
  }
  function write(value: StoredLinks) {
    atomicWriteFileSync(file, JSON.stringify(value), undefined, { mode: 0o600, syncData: true });
  }
  /** The first person to come with a call gets the notice for good. */
  function bind(person: string | null): NetworkResult<StoredLinks | null> {
    const result = read();
    // Without a folder that can be read there is no file to bind.
    if (!result.ok || !result.value || result.value.person || !person || unsafe()) return result;
    const value = { ...result.value, person };
    try {
      write(value);
    } catch {
      // A read must still answer the notice; the file stays unbound for the next call to try.
    }
    return { ok: true, value };
  }

  function get(person: string | null): Notice {
    const now = bind(person);
    if (!now.ok || !now.value) return now;
    return { ok: true, value: belongs(now.value, person) ? shown(now.value) : null };
  }

  function dismiss(id: string | null, person: string | null): Notice {
    const now = bind(person);
    if (!now.ok || !now.value) return now;
    if (!belongs(now.value, person)) return { ok: true, value: null };
    if (unsafe()) {
      dismissed = id === null;
      return get(person);
    }
    const others = <T extends { id: string }>(list: T[]) => list.filter((one) => one.id !== id);
    const { machines, people } = now.value;
    const left = { ...now.value, machines: others(machines), people: others(people) };
    return save(id === null ? null : left);
  }
  function save(left: StoredLinks | null): Notice {
    if (!left || Object.values(shown(left)).every((list) => list.length === 0)) {
      rmSync(file, { force: true });
      return { ok: true, value: null };
    }
    write(left);
    return { ok: true, value: shown(left) };
  }
  // Old link ids do not survive enrollment. Names are only a hint for this notice,
  // never authority for connecting, sending messages or granting access.
  function connected(person: string | null, local: string, machines: readonly MachineEntry[]) {
    const result = bind(person);
    if (!result.ok) throw Error('Unreadable links notice');
    const notice = result.value;
    if (!notice?.machines.length) return false;
    // Still pending, for when its own person is back.
    if (!belongs(notice, person)) return true;
    const mine = machines.filter((m) => m.id !== local && m.access === 'owner');
    const counts = new Map<string, number>();
    for (const { name } of notice.machines) counts.set(name, (counts.get(name) ?? 0) + 1);
    const remaining = notice.machines.filter((old) => {
      if (counts.get(old.name) !== 1) return true;
      const candidates = mine.filter((m) => m.name === old.name);
      const match = candidates[0];
      return (
        candidates.length !== 1 ||
        match.access !== 'owner' ||
        !match.online ||
        old.system === null ||
        old.system !== match.system
      );
    });
    if (remaining.length !== notice.machines.length) save({ ...notice, machines: remaining });
    return remaining.length > 0;
  }
  return { get, dismiss, connected };
}
export type LinksReplacedFile = ReturnType<typeof createLinksReplaced>;
