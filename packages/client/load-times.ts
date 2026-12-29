import type { LoadKind } from '@conduit/workspace/contracts/load-times';
import type { DiffScope } from '@conduit/workspace/protocol';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { createLoads } from './loads';

// see docs/specs/2026-12-26-observability.md §12

export const fileLoad = (path: string) => `file ${path}`;
export const folderLoad = (path: string) => `folder ${path}`;
export const diffLoad = (path: string, { base, side }: DiffScope) =>
  JSON.stringify(['diff', path, base, side]);
export const changesLoad = (session: string) => `changes ${session}`;
export const terminalLoad = (session: string) => `terminal ${session}`;
export const sessionLoad = (session: string) => `session ${session}`;

type Recorder = Pick<ReturnType<typeof createLoads>, 'begin' | 'drawn' | 'follow' | 'leave'>;
let recorder: Recorder | undefined;
/** Only Desktop has one: a browser has no log, and would download the code for nothing. */
export function recordLoads(to: Recorder) {
  recorder = to;
}
export const beginLoad = (key: string, kind: LoadKind | 'file', id: string, on?: string) =>
  recorder?.begin(key, kind, id, on);
export const drawnLoad = (key: string, failed?: boolean) => recorder?.drawn(key, failed);
export const leaveLoad = (key: string) => recorder?.leave(key);

/** For a view that waits from the moment it is there. */
export function useLoad(key: string, kind: LoadKind, id: string, ready: boolean) {
  // Before the effect that says it is drawn, which a child runs ahead of its parent's.
  useLayoutEffect(() => {
    beginLoad(key, kind, id);
    return () => leaveLoad(key);
  }, [key, kind, id]);
  useEffect(() => {
    if (ready) drawnLoad(key);
  }, [key, ready]);
}

/** `on`: the load of what the agent shows, or null when that needs none. */
export function useSessionLoad(session: string | undefined, on: string | null) {
  const onRef = useRef(on);
  onRef.current = on;
  useLayoutEffect(() => {
    if (session === undefined) return;
    const key = sessionLoad(session);
    beginLoad(key, 'session', session, onRef.current ?? key);
    return () => leaveLoad(key);
  }, [session]);
  // The tab of the agent from before can still be there for one render.
  useLayoutEffect(() => {
    if (session === undefined) return;
    const key = sessionLoad(session);
    recorder?.follow(key, on ?? key);
    if (on === null) drawnLoad(key);
  }, [session, on]);
}
