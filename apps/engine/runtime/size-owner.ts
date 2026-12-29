import type { SizeGrant, SizeReport, SizeViewer } from '@conduit/workspace/contracts/terminal-size';
import type { TermGeometry } from '@conduit/workspace/protocol';

const SIZE_CLAIM_INTERVAL_MS = 500;

export interface SizeArbiterDeps {
  enrolled?: boolean;
  /** Told before `apply`, and after any report that was ignored. Must not throw. */
  announce(sessionId: string, size: TermGeometry, owner: SizeViewer | null): void;
  apply(sessionId: string, size: TermGeometry): void;
  currentSize(sessionId: string): TermGeometry | undefined;
  now(): number;
  after(fn: () => void, ms: number): () => void;
}

export interface SizeArbiter {
  report(sessionId: string, viewer: SizeViewer, report: SizeReport, generation?: number): boolean;
  claim(sessionId: string, viewer: SizeViewer, generation: number): boolean;
  /**
   * Gives the terminal a size that nobody owns, until any viewer claims or sets one. Who owned the size still does, but
   * its window is told that nobody does, so that it follows. Returns what gives the size back, which asks for nobody's
   * rights, or undefined when one is lent already.
   */
  lend(sessionId: string, size: TermGeometry): (() => void) | undefined;
  grantOf(sessionId: string): SizeGrant;
  allowsInput(sessionId: string, viewer: SizeViewer, generation?: number): boolean;
  subscribe(listener: (sessionId: string, grant: SizeGrant) => void): () => void;
  viewing(sessionId: string, viewer: SizeViewer): void;
  left(sessionId: string, viewer: SizeViewer): void;
  /** Every session the viewer was in: an app or a link that went away. */
  leftEverywhere(match: (viewer: SizeViewer) => boolean): void;
  ownerOf(sessionId: string): SizeViewer | null;
  forget(sessionId: string): void;
  stop(): void;
}

interface SessionSize {
  viewers: Map<string, SizeViewer>;
  owner: SizeViewer | null;
  size?: TermGeometry;
  lent?: { size: TermGeometry; before: TermGeometry };
  lastTransfer: number | null;
  generation: number;
  pending?: { viewer: SizeViewer; cancel: () => void };
}

function viewerKey(viewer: SizeViewer): string {
  switch (viewer.kind) {
    case 'app':
      return 'app';
    case 'cloud':
      return JSON.stringify(['cloud', viewer.deviceId, viewer.attach]);
    case 'link':
      return JSON.stringify(['link', viewer.machineId, viewer.viewId]);
  }
}

export function createSizeArbiter(deps: SizeArbiterDeps): SizeArbiter {
  const sessions = new Map<string, SessionSize>();
  const listeners = new Set<(id: string, grant: SizeGrant) => void>();
  const grantOf = (id: string): SizeGrant => {
    const session = sessions.get(id);
    return { viewer: session?.owner ?? null, generation: session?.generation ?? 0 };
  };
  const ownsGrant = (id: string, viewer: SizeViewer, generation?: number): boolean => {
    const grant = grantOf(id);
    return (
      grant.viewer !== null &&
      viewerKey(grant.viewer) === viewerKey(viewer) &&
      (viewer.kind !== 'cloud' || grant.generation === generation)
    );
  };
  const sessionFor = (id: string) => {
    let session = sessions.get(id);
    if (!session) {
      session = { viewers: new Map(), owner: null, lastTransfer: null, generation: 0 };
      sessions.set(id, session);
    }
    return session;
  };

  const clearPending = (session: SessionSize) => {
    session.pending?.cancel();
    session.pending = undefined;
  };

  const announce = (id: string, session: SessionSize) => {
    const size = session.lent?.size ?? session.size ?? deps.currentSize(id);
    if (size) deps.announce(id, size, session.lent ? null : session.owner);
  };

  const giveBack = (id: string, session: SessionSize) => {
    if (!session.lent) return;
    session.size = session.lent.before;
    session.lent = undefined;
    announce(id, session);
    deps.apply(id, session.size);
  };

  const transfer = (id: string, session: SessionSize, viewer: SizeViewer | null) => {
    if (
      session.owner === viewer ||
      (session.owner && viewer && viewerKey(session.owner) === viewerKey(viewer))
    )
      return;
    if (deps.enrolled) clearPending(session);
    session.lastTransfer = deps.now();
    session.owner = viewer;
    session.generation += 1;
    const grant = grantOf(id);
    for (const listener of listeners) listener(id, grant);
  };

  const accept = (id: string, session: SessionSize, viewer: SizeViewer, size: TermGeometry) => {
    session.lent = undefined;
    transfer(id, session, viewer);
    session.size = size;
    deps.announce(id, size, viewer);
    deps.apply(id, size);
  };

  const left = (id: string, viewer: SizeViewer) => {
    const session = sessions.get(id);
    if (!session) return;
    const key = viewerKey(viewer);
    session.viewers.delete(key);
    if (session.pending && viewerKey(session.pending.viewer) === key) clearPending(session);
    if (session.owner && viewerKey(session.owner) === key) {
      if (deps.enrolled) transfer(id, session, null);
      else session.owner = null;
      announce(id, session);
    }
  };

  return {
    grantOf,
    allowsInput: (id, viewer, generation) => !deps.enrolled || ownsGrant(id, viewer, generation),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    claim(id, viewer, generation) {
      const session = sessions.get(id);
      if (
        !deps.enrolled ||
        !session?.viewers.has(viewerKey(viewer)) ||
        session.generation !== generation
      )
        return false;
      // Another device sets its own size right after this. The machine's window goes on with what it had.
      if (viewer.kind === 'app') giveBack(id, session);
      transfer(id, session, viewer);
      announce(id, session);
      return true;
    },
    lend(id, size) {
      const session = sessionFor(id);
      const before = deps.currentSize(id);
      if (session.lent || !before) return;
      const lent = { size, before };
      session.lent = lent;
      announce(id, session);
      deps.apply(id, size);
      return () => {
        if (session.lent === lent) giveBack(id, session);
      };
    },
    report(id, viewer, report, generation) {
      if (
        viewer.kind === 'cloud' &&
        (!deps.enrolled || report.claim || !ownsGrant(id, viewer, generation))
      )
        return false;
      const session = sessionFor(id);
      const key = viewerKey(viewer);
      session.viewers.set(key, viewer);
      const owns = session.owner !== null && viewerKey(session.owner) === key;
      const first = session.owner === null && session.viewers.size === 1;
      if (!report.claim && !owns && !first) {
        announce(id, session);
        return false;
      }

      if (report.claim) clearPending(session);
      const remaining =
        session.lastTransfer === null
          ? 0
          : session.lastTransfer + SIZE_CLAIM_INTERVAL_MS - deps.now();
      if (report.claim && !owns && remaining > 0) {
        const pending = {
          viewer,
          cancel: deps.after(() => {
            if (session.pending !== pending) return;
            session.pending = undefined;
            accept(id, session, viewer, report.size);
          }, remaining),
        };
        session.pending = pending;
        giveBack(id, session);
        announce(id, session);
        return true;
      }
      accept(id, session, viewer, report.size);
      return true;
    },
    viewing(id, viewer) {
      sessionFor(id).viewers.set(viewerKey(viewer), viewer);
    },
    left,
    leftEverywhere(match) {
      for (const [id, session] of sessions) {
        for (const viewer of session.viewers.values()) {
          if (match(viewer)) left(id, viewer);
        }
      }
    },
    ownerOf(id) {
      const session = sessions.get(id);
      return (!session?.lent && session?.owner) || null;
    },
    forget(id) {
      const session = sessions.get(id);
      if (session) {
        clearPending(session);
        session.lent = undefined;
        if (deps.enrolled) transfer(id, session, null);
      }
      sessions.delete(id);
    },
    stop() {
      for (const session of sessions.values()) {
        clearPending(session);
        session.lent = undefined;
      }
      sessions.clear();
      listeners.clear();
    },
  };
}
