// What the renderer knows about language servers: the host's server statuses and which languages
// the host's registry serves. Nothing here names a language — "does X have a server" is always
// answered from the host's list (spec docs/specs/archive/2026-09-22-language-server-go.md §3.1).

import { split } from '@conduit/workspace/contracts/machine-id';
import type {
  LspDocState,
  LspLanguageInfo,
  LspServerStatus,
  LspTrustState,
} from '@conduit/workspace/lsp-protocol';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

let servers: readonly LspServerStatus[] = [];
let languages: readonly LspLanguageInfo[] = [];
let trust: LspTrustState = { trusted: [], prompt: null };
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

/** `stopped` removes the entry: a stopped server is one the host no longer holds. */
export function applyLspStatus(s: LspServerStatus): void {
  const rest = servers.filter((x) => x.serverKey !== s.serverKey);
  servers = s.state === 'stopped' ? rest : [...rest, s];
  notify();
}

export function seedLspState(snapshot: {
  servers: readonly LspServerStatus[];
  languages: readonly LspLanguageInfo[];
}): void {
  servers = snapshot.servers.filter((s) => s.state !== 'stopped');
  languages = snapshot.languages;
  notify();
}

export function lspStateForKey(serverKey: string | null): LspDocState | null {
  if (serverKey === null) return null;
  return servers.find((s) => s.serverKey === serverKey)?.state ?? null;
}

/** The server for a doc's language — any of its ids, so a `.h` (`c`) finds clangd. */
export function lspLanguage(languageId: string): LspLanguageInfo | null {
  return languages.find((l) => l.languageIds.includes(languageId)) ?? null;
}

type Catalog = readonly LspLanguageInfo[];
const EMPTY_CATALOG: Catalog = [];
const EMPTY_REMOTE_CATALOGS: ReadonlyMap<string, Catalog> = new Map();

export function languageCatalogFor(
  path: string,
  local: Catalog,
  remote: ReadonlyMap<string, Catalog>,
): Catalog {
  const { machine } = split(path);
  return machine ? (remote.get(machine) ?? EMPTY_CATALOG) : local;
}

/** Track only the remote catalogs needed by the open documents in this window. */
export function useRemoteLspCatalogs(
  machineKey: string,
  read: (machine: string) => Promise<Catalog>,
): ReadonlyMap<string, Catalog> {
  const machines = useMemo(() => (machineKey ? machineKey.split(',') : []), [machineKey]);
  const [catalogs, setCatalogs] = useState(EMPTY_REMOTE_CATALOGS);
  const current = useRef(EMPTY_REMOTE_CATALOGS);
  useEffect(() => {
    let active = true;
    const needed = new Set(machines);
    const kept = new Map([...current.current].filter(([machine]) => needed.has(machine)));
    current.current = kept;
    setCatalogs(kept);
    for (const machine of machines) {
      if (kept.has(machine)) continue;
      void read(machine).then(
        (catalog) => {
          if (!active) return;
          current.current = new Map(current.current).set(machine, catalog);
          setCatalogs(current.current);
        },
        () => {},
      );
    }
    return () => {
      active = false;
    };
  }, [machines, read]);
  return catalogs;
}

export function servedLanguageIds(langs: readonly LspLanguageInfo[]): Set<string> {
  return new Set(langs.flatMap((l) => l.languageIds));
}

export function hasLanguageServer(languageId: string): boolean {
  return lspLanguage(languageId) !== null;
}

export function subscribeLspStatus(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useLspStatuses(): readonly LspServerStatus[] {
  return useSyncExternalStore(subscribeLspStatus, () => servers);
}

export function useLspLanguages(): readonly LspLanguageInfo[] {
  return useSyncExternalStore(subscribeLspStatus, () => languages);
}

/** The host's Workspace Trust state, as last pushed. The renderer only mirrors it. */
export function applyTrustState(state: LspTrustState): void {
  trust = state;
  notify();
}

export function useLspTrust(): LspTrustState {
  return useSyncExternalStore(subscribeLspStatus, () => trust);
}

/** The keyboard route to the prompt: the id of the prompt the user just asked for. The prompt takes
 *  focus only when THAT prompt is the one showing — never another folder's, whose Trust a
 *  reflexive Enter would press (docs/specs/archive/2026-09-23-workspace-trust.md §3). */
let focusTarget: string | null = null;

export function setTrustFocusTarget(promptId: string | null): void {
  if (focusTarget === promptId) return;
  focusTarget = promptId;
  notify();
}

export function useTrustFocusTarget(): string | null {
  return useSyncExternalStore(subscribeLspStatus, () => focusTarget);
}

/** The language a "Trust Current Folder" prompt names: the active file's when it is served. */
export function trustLanguageFor(
  languageId: string | null,
  langs: readonly LspLanguageInfo[],
): LspLanguageInfo | undefined {
  return (languageId !== null && langs.find((l) => l.languageIds.includes(languageId))) || langs[0];
}

/** Languages with a server entry the host still holds — running, absent or crashed alike: the
 *  palette's restart is the way out of every one of those (spec §2.2 "Manual recovery"). */
export function restartableLanguages(
  statuses: readonly LspServerStatus[],
  langs: readonly LspLanguageInfo[],
): LspLanguageInfo[] {
  return langs.filter((l) =>
    statuses.some((s) => s.languageId === l.languageId && s.state !== 'stopped'),
  );
}
