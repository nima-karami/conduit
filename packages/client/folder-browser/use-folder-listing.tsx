import type { FolderCalls, FolderEntry, FolderListing } from '@conduit/protocol/network/folders';
import { createLatest } from '@conduit/workspace/latest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FOLDER_STR, type FolderFailure } from './folder-browser-strings';
import { folderName } from './folder-crumbs';

const OFFLINE_RETRY_MS = 2000;
/** How often a list nobody asked for is asked for: a machine that has just started answers late. */
const RETURN_ASKS = 4;
const DETAILS_MAX = 64;

export interface FolderNotice {
  failure: Exclude<FolderFailure, 'offline'>;
  folder: string;
  /** Set when asking again can help: a folder, or null for the last one used. */
  again?: string | null;
}
export interface FolderDetails {
  access: FolderEntry['access'];
  branch: string | null;
  agents: number;
}
export interface FolderBrowsing {
  /** The last list that arrived. It stays while the next one loads or fails. */
  listing: FolderListing | null;
  recent: readonly string[];
  details: ReadonlyMap<string, FolderDetails>;
  loading: boolean;
  offline: boolean;
  notice: FolderNotice | null;
  /** Resolves to true once the folder is on screen. */
  open(path: string): Promise<boolean>;
  refuse(entry: FolderEntry): void;
  /** Opens at the last folder used, as on arrival. */
  restart(): Promise<void>;
  create(name: string): Promise<FolderEntry | null>;
  want(paths: readonly string[]): void;
  wentOffline(): void;
}

export function useFolderListing(
  calls: FolderCalls,
  hidden: boolean,
  online: boolean,
): FolderBrowsing {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const [details, setDetails] = useState<ReadonlyMap<string, FolderDetails>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(!online);
  const [notice, setNotice] = useState<FolderNotice | null>(null);
  const shown = useRef<FolderListing | null>(null);
  /** Only the newest request may change the screen. */
  const turns = useRef(createLatest());
  const asked = useRef(new Set<string>());
  const creating = useRef(false);
  const hiddenNow = useRef(hidden);
  hiddenNow.current = hidden;

  const wentOffline = useCallback(() => {
    setNotice(null);
    setOffline(true);
  }, []);

  const load = useCallback(
    async (path: string | null, mine: number, asks = 1): Promise<boolean> => {
      setLoading(true);
      let reply = await calls.list({ path, hidden: hiddenNow.current });
      for (let asked = 1; asked < asks && turns.current.isLast(mine); asked++) {
        if (reply.ok || reply.error !== 'timeout') break;
        reply = await calls.list({ path, hidden: hiddenNow.current });
      }
      if (!turns.current.isLast(mine)) return false;
      setLoading(false);
      if (reply.ok) {
        shown.current = reply.value;
        asked.current.clear();
        setListing(reply.value);
        setOffline(false);
        setNotice(null);
        return true;
      }
      if (reply.error === 'offline') {
        wentOffline();
        return false;
      }
      setOffline(false);
      const failed: FolderNotice = {
        failure: reply.error,
        folder: folderName(path ?? '~'),
        ...(reply.error === 'timeout' && path !== null ? { again: path } : {}),
      };
      if (shown.current === null && path !== null) {
        const home = await load(null, mine);
        if (home) setNotice(failed);
        return home;
      }
      if (reply.error === 'not-found' && shown.current) {
        const entries = shown.current.entries.filter((entry) => entry.path !== path);
        shown.current = { ...shown.current, entries };
        setListing(shown.current);
      }
      setNotice(failed);
      return false;
    },
    [calls, wentOffline],
  );

  const open = useCallback((path: string) => load(path, turns.current.ask()), [load]);

  const start = useCallback(async () => {
    const mine = turns.current.ask();
    setLoading(true);
    let reply = await calls.recent();
    // A slow machine or link must not decide where the browser opens, so a late answer is asked for again.
    if (!reply.ok && reply.error === 'timeout' && turns.current.isLast(mine))
      reply = await calls.recent();
    if (!turns.current.isLast(mine)) return;
    if (!reply.ok && reply.error === 'offline') {
      setLoading(false);
      wentOffline();
      return;
    }
    if (reply.ok) setRecent(reply.value.recent);
    const opened = await load(reply.ok ? reply.value.last : null, mine);
    if (opened && !reply.ok && reply.error === 'timeout')
      setNotice({ failure: 'timeout', folder: FOLDER_STR.lastFolder, again: null });
  }, [calls, load, wentOffline]);

  const refresh = useCallback(
    () => (shown.current ? open(shown.current.path) : start()),
    [open, start],
  );

  const comeBack = useCallback(
    () => (shown.current ? load(shown.current.path, turns.current.ask(), RETURN_ASKS) : start()),
    [load, start],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed `hidden` asks for the list again.
  useEffect(() => {
    void refresh();
    return () => {
      turns.current.ask();
    };
  }, [refresh, hidden]);

  const wasOnline = useRef(online);
  useEffect(() => {
    if (wasOnline.current === online) return;
    wasOnline.current = online;
    if (online) void comeBack();
    else wentOffline();
  }, [online, comeBack, wentOffline]);

  useEffect(() => {
    if (!offline || loading) return;
    const timer = setTimeout(() => void comeBack(), OFFLINE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [offline, loading, comeBack]);

  const refuse = useCallback((entry: FolderEntry) => {
    if (entry.access !== 'ok') setNotice({ failure: entry.access, folder: entry.name });
  }, []);

  const create = useCallback(
    async (name: string) => {
      const at = shown.current;
      if (!at || creating.current) return null;
      const mine = turns.current.ask();
      creating.current = true;
      const reply = await calls.create({ parent: at.path, name });
      creating.current = false;
      if (!turns.current.isLast(mine)) return null;
      if (!reply.ok) {
        if (reply.error === 'offline') wentOffline();
        else setNotice({ failure: reply.error, folder: name });
        return null;
      }
      if (!(await load(at.path, mine))) return null;
      const now = shown.current;
      // The list leaves out hidden folders and those past its limit, but this one was just asked for.
      if (now && !now.entries.some((entry) => entry.path === reply.value.path)) {
        shown.current = { ...now, entries: [reply.value, ...now.entries] };
        setListing(shown.current);
      }
      return reply.value;
    },
    [calls, load, wentOffline],
  );

  const want = useCallback(
    (paths: readonly string[]) => {
      const missing = paths.filter((path) => !asked.current.has(path));
      for (const path of missing) asked.current.add(path);
      for (let i = 0; i < missing.length; i += DETAILS_MAX) {
        void calls.details({ paths: missing.slice(i, i + DETAILS_MAX) }).then((reply) => {
          // Details are extra: the list is complete without them, and a new list asks again.
          if (!reply.ok) return;
          setDetails((old) => {
            const next = new Map(old);
            for (const { path, ...found } of reply.value) next.set(path, found);
            return next;
          });
        });
      }
    },
    [calls],
  );

  return {
    listing,
    recent,
    details,
    loading,
    offline,
    notice,
    open,
    refuse,
    restart: start,
    create,
    want,
    wentOffline,
  };
}
