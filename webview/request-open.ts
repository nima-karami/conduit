import { useSyncExternalStore } from 'react';
import type { RequestView } from '../src/conduit-mcp/request-types';
import { type OpenAs, openAsOf } from './request-view-model';
import { getRequestsSnapshot } from './use-conduit-mcp';

interface RequestOpeners {
  openTab(r: RequestView): void;
  openTerminal(sessionId: string): void;
  openRemote(machineId: string, sessionId: string): boolean;
  closeTab(requestId: string): void;
}

interface RequestPopupStore {
  open(id: string): void;
  close(): void;
  current(): string | null;
  subscribe(cb: () => void): () => void;
}

export interface RequestOpenDeps {
  openAs(r: RequestView): OpenAs;
  requests(): readonly RequestView[];
}

export function createRequestOpen(deps: RequestOpenDeps) {
  let openers: RequestOpeners | null = null;
  let popupId: string | null = null;
  const popupListeners = new Set<() => void>();
  const emitPopup = () => {
    for (const l of popupListeners) l();
  };

  const requestPopup: RequestPopupStore = {
    open(id) {
      popupId = id;
      emitPopup();
    },
    close() {
      if (popupId === null) return;
      popupId = null;
      emitPopup();
    },
    current: () => popupId,
    subscribe(cb) {
      popupListeners.add(cb);
      return () => {
        popupListeners.delete(cb);
      };
    },
  };

  function setRequestOpeners(o: RequestOpeners | null): void {
    openers = o;
  }

  function openRequest(id: string, opts?: { asTab?: boolean }): boolean {
    const o = openers;
    const r = deps.requests().find((x) => x.id === id);
    if (!o || !r) return false;
    let as = deps.openAs(r);
    if (opts?.asTab && as !== 'terminal') as = 'tab';
    if (as === 'popup') {
      requestPopup.open(id);
      return true;
    }
    if (as === 'tab') {
      o.openTab(r);
      return true;
    }
    return openRequestTerminal(r);
  }

  function openRequestTerminal(r: RequestView): boolean {
    if (r.remote) {
      const id = r.remote.sessionId;
      return id !== undefined && openers?.openRemote(r.machine, id) === true;
    }
    return r.session !== null && openSessionTerminal(r.session);
  }

  function openSessionTerminal(sessionId: string): boolean {
    const o = openers;
    if (!o) return false;
    o.openTerminal(sessionId);
    return true;
  }

  function closeRequestTab(requestId: string): boolean {
    const o = openers;
    if (!o) return false;
    o.closeTab(requestId);
    return true;
  }

  return {
    openRequest,
    openRequestTerminal,
    openSessionTerminal,
    closeRequestTab,
    requestPopup,
    setRequestOpeners,
  };
}

const instance = createRequestOpen({
  openAs: openAsOf,
  requests: () => getRequestsSnapshot()?.open ?? [],
});

export const {
  openRequest,
  openRequestTerminal,
  openSessionTerminal,
  closeRequestTab,
  requestPopup,
  setRequestOpeners,
} = instance;

export function usePopupRequest(): string | null {
  return useSyncExternalStore(requestPopup.subscribe, requestPopup.current);
}
