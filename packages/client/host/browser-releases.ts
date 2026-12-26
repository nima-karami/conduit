import type { HostToWebview } from '@conduit/workspace/protocol';
import { changelogEntries } from '@conduit/workspace/workbench/changelog';
import { getDirtySnapshot } from '../editor/dirty-store';

const seenKey = 'conduit.web.releaseSeen';
const stable = /^\d+\.\d+\.\d+$/;
function newer(next: string, current: string) {
  if (!stable.test(next) || !stable.test(current)) return false;
  const before = current.split('.').map(Number);
  const after = next.split('.').map(Number);
  const i = after.findIndex((value, index) => value !== before[index]);
  return i !== -1 && after[i] > before[i];
}

function seen() {
  try {
    return localStorage.getItem(seenKey);
  } catch {
    return null;
  }
}
function remember(version: string) {
  try {
    const previous = seen();
    if (!previous || newer(version, previous)) localStorage.setItem(seenKey, version);
  } catch {
    // Private browsing can disable storage. The release history still works.
  }
}

export function createBrowserReleases(version: string, emit: (message: HostToWebview) => void) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let checking = false;
  let ready = false;
  let offered = false;
  async function load() {
    const response = await fetch('/releases.json', {
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok) throw Error('Release history unavailable');
    const data: unknown = await response.json();
    if (
      !data ||
      typeof data !== 'object' ||
      !('version' in data) ||
      typeof data.version !== 'string' ||
      !stable.test(data.version) ||
      !('changelog' in data) ||
      typeof data.changelog !== 'string'
    )
      throw Error('Invalid release history');
    const entries = changelogEntries(data.changelog);
    if (!entries.length) throw Error('Missing release history');
    return {
      version: data.version,
      changelog: data.changelog,
      notes: (id: string) => entries.find((e) => e.version === id && e.published)?.body || null,
    };
  }
  async function installed() {
    const last = seen();
    let notes: string | null = null;
    if (last && newer(version, last)) {
      try {
        notes = (await load()).notes(version);
      } catch {
        // A temporary failure should leave the announcement available on the next visit.
      }
    } else if (!last && stable.test(version)) remember(version);
    if (signal.aborted) return;
    offered = !!notes;
    emit({ type: 'releaseNotes', version, notes, showToast: offered });
  }
  async function check() {
    if (checking) return;
    checking = true;
    ready = false;
    emit({ type: 'updateStatus', status: 'checking' });
    try {
      const latest = await load();
      if (signal.aborted) return;
      ready = newer(latest.version, version);
      if (ready)
        emit({
          type: 'updateStatus',
          status: 'ready',
          version: latest.version,
          releaseNotes: latest.notes(latest.version) ?? undefined,
        });
      else emit({ type: 'updateStatus', status: 'up-to-date' });
    } catch {
      if (!signal.aborted)
        emit({
          type: 'updateStatus',
          status: 'error',
          message: 'Could not check for web updates.',
        });
    } finally {
      checking = false;
    }
  }
  return {
    installed,
    check,
    async history() {
      return (await load()).changelog;
    },
    shown(id: string) {
      if (offered && id === version) {
        offered = false;
        remember(version);
      }
    },
    reload() {
      if (!ready)
        return emit({ type: 'error', message: 'Check for a web update before reloading.' });
      if (getDirtySnapshot().size)
        return emit({ type: 'error', message: 'Save your changes before reloading this tab.' });
      location.reload();
    },
    close() {
      lifetime.abort();
    },
  };
}
