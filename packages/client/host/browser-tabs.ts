import { split } from '@conduit/workspace/contracts/machine-id';
import { parseDocs, serializeDocs } from '@conduit/workspace/persistence';
import type { PersistedDoc } from '@conduit/workspace/protocol';

interface BrowserTabs {
  agents: string[];
  selected: string | null;
  docs: PersistedDoc[];
}

const empty = (): BrowserTabs => ({ agents: [], selected: null, docs: [] });
const remoteId = (value: unknown): value is string =>
  typeof value === 'string' && split(value).machine !== null;

export function browserTabs(person: string, shared = localStorage, own = sessionStorage) {
  const key = `conduit.browser.settings.${person}.tabs`;
  const generationKey = `${key}.generation`;
  function generation() {
    return shared.getItem(generationKey) ?? '';
  }
  let started: string | null = null;
  let last: string | null = null;
  function read(storage: Storage): BrowserTabs | null {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.generation !== started || !Array.isArray(parsed.agents)) return null;
    const agents = [...new Set<string>(parsed.agents.filter(remoteId))];
    const selected = agents.includes(parsed.selected) ? parsed.selected : null;
    const docs = parseDocs(parsed.docs).filter(({ kind, path, sessionId }) => {
      const machine = split(sessionId).machine;
      return (
        machine !== null && (kind === 'web' || (kind === 'file' && split(path).machine === machine))
      );
    });
    return { agents, selected, docs };
  }
  return {
    load(): BrowserTabs {
      try {
        started = generation();
        return read(own) ?? read(shared) ?? empty();
      } catch {
        return empty();
      }
    },
    save({ agents, selected, docs }: BrowserTabs) {
      try {
        if (started === null || started !== generation()) return;
        const raw = JSON.stringify({
          generation: started,
          agents,
          selected,
          docs: serializeDocs(docs),
        });
        if (raw === last) return;
        own.setItem(key, raw);
        shared.setItem(key, raw);
        last = raw;
      } catch {
        // Private browsing can disable storage without disabling the Editor.
      }
    },
    clear() {
      try {
        shared.setItem(generationKey, crypto.randomUUID());
        own.removeItem(key);
        shared.removeItem(key);
      } catch {
        // The account can still be signed out when storage is disabled.
      }
    },
  };
}
