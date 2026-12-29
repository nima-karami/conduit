import type { ResolveConversationResume } from '@conduit/workspace/contracts/agent-identity';
import type { DisplayFacts } from '@conduit/workspace/contracts/frames';
import type {
  AppSessionView,
  ServerEvents,
  ServerMethods,
} from '@conduit/workspace/contracts/server-protocol';
import type { ControlCommand, ControlEvent } from '@conduit/workspace/contracts/terminal-control';
import {
  APP_ATTACH_HISTORY_LINES,
  type AttachTarget,
  type FirstPaint,
  type TerminalLink,
  type TerminalLinkFactory,
} from '@conduit/workspace/contracts/terminal-link';
import type { SizeOwnerState } from '@conduit/workspace/contracts/terminal-size';
import type {
  HostToWebview,
  TermGeometry,
  TermStartMode,
  WebviewToHost,
} from '@conduit/workspace/protocol';
import type { AppSessionStore } from '@conduit/workspace/workbench/app-session-store';
import { type AppLog, ServerCallError, type ServerClient } from '../engine/server-client';

type StartResult = ServerMethods['sessions.start']['result'];

/** A mounted renderer pane: everything the host keeps to show one session's terminal in it. */
interface Pane {
  size: TermGeometry;
  owner: SizeOwnerState['owner'];
  link: TerminalLink | undefined;
  target: AttachTarget | undefined;
  generation: number | null;
  /** A program ended under this generation: no re-attach until the session runs a new one. */
  endedGeneration: number | null;
  starting: boolean;
  /**
   * term.show bytes that arrived while sessions.start was in flight: the server shows its
   * can't-start line before it replies, but the reply's prelude (the replayed history) goes first.
   */
  heldShow: string[] | null;
  /** restartSeq bumped: the renderer remounts this pane, so it attaches nothing more. */
  retired: boolean;
  exitShown: boolean;
  mode: TermStartMode;
  /** A view's stored output is in the xterm: a reconnect must not write it again. */
  viewed: boolean;
}

interface KnownControl {
  control?: ControlEvent;
  asked: Map<string, Extract<ControlEvent, { t: 'asked' }>>;
}

export interface TerminalHostDeps {
  /** The lifecycle's current connection; null while down, so the host survives reconnects. */
  client: () => Pick<ServerClient, 'call' | 'notify'> | null;
  links: TerminalLinkFactory;
  store: Pick<AppSessionStore, 'get' | 'generationOf'>;
  sendToOwner(sessionId: string, m: HostToWebview): void;
  log: AppLog;
}

/**
 * The renderer's `term:*` over C2 and C5: input, size and facts go to the server (the only active
 * viewer, D19); bytes come from an hc observer link. Status is read only from `sessions.changed`;
 * a link's CLOSE never changes it.
 */
export function createTerminalHost(d: TerminalHostDeps) {
  const panes = new Map<string, Pane>();
  const facts = new Map<string, DisplayFacts>();
  /** What the server last said of each terminal: a pane that mounts later has to know it too. */
  const controls = new Map<string, KnownControl>();
  const tellControl = (sessionId: string, event: ControlEvent) =>
    d.sendToOwner(sessionId, { type: 'term:control', sessionId, event });

  const writePaint = (sessionId: string, paint: FirstPaint) => {
    if (paint.data)
      d.sendToOwner(sessionId, {
        type: 'term:data',
        sessionId,
        data: paint.data,
        replay: paint.replay,
      });
  };

  const showExit = (sessionId: string, pane: Pane, code: number | null | undefined) => {
    if (pane.exitShown) return;
    pane.exitShown = true;
    if (typeof code === 'number') d.sendToOwner(sessionId, { type: 'term:exit', sessionId, code });
    else
      d.sendToOwner(sessionId, {
        type: 'term:data',
        sessionId,
        data: '\r\n\x1b[2m[process exited]\x1b[0m\r\n',
      });
  };

  const current = (sessionId: string, pane: Pane) => panes.get(sessionId) === pane;

  const releaseShow = (sessionId: string, pane: Pane) => {
    const held = pane.heldShow;
    pane.heldShow = null;
    if (!held || !current(sessionId, pane)) return;
    for (const data of held) d.sendToOwner(sessionId, { type: 'term:data', sessionId, data });
  };

  async function attach(
    sessionId: string,
    pane: Pane,
    target: AttachTarget,
    generation: number | null,
    history: number,
  ): Promise<boolean> {
    let held: TerminalLink | undefined;
    const early: string[] = [];
    let link: TerminalLink;
    try {
      link = await d.links.attach(sessionId, target, pane.size, history, {
        data: (data) => {
          // First-paint completion resolves the attach promise on a microtask; later data in the
          // same stream turn must wait so it cannot be emitted ahead of the first paint.
          if (!held) early.push(data);
          else if (pane.link === held)
            d.sendToOwner(sessionId, { type: 'term:data', sessionId, data });
        },
        size: () => {},
        closed: (reason, exitCode, restartable) => {
          d.log('info', 'terminal link closed', { sessionId, reason, exitCode, restartable });
          if (pane.link !== held) return;
          pane.link = undefined;
          // This link's own generation: the pane may already be on the next one, still attaching.
          if (!restartable) pane.endedGeneration = generation;
        },
      });
    } catch (error) {
      d.log('warn', 'terminal attach failed', { sessionId, error });
      return false;
    }
    if (!current(sessionId, pane) || pane.retired) {
      link.close();
      return false;
    }
    pane.link?.close();
    pane.link = link;
    pane.target = target;
    pane.generation = generation;
    pane.exitShown = false;
    writePaint(sessionId, link.firstPaint);
    for (const data of early.splice(0))
      d.sendToOwner(sessionId, { type: 'term:data', sessionId, data });
    held = link;
    return true;
  }

  /** `sessions.retryLaunch` answers like `sessions.start`, so a retry takes this same path (W7 S4). */
  async function run(
    sessionId: string,
    pane: Pane,
    method:
      | 'sessions.start'
      | 'sessions.retryLaunch'
      | ResolveConversationResume = 'sessions.start',
  ): Promise<boolean> {
    const c = d.client();
    if (!c || pane.starting || pane.retired) return false;
    pane.starting = true;
    pane.heldShow = [];
    try {
      // One ordered pipe: these shape the server's first attach (term.facts doc, C2).
      if (pane.owner === 'you') c.notify('term.resize', { sessionId, ...pane.size });
      const f = facts.get(sessionId);
      if (f) c.notify('term.facts', { sessionId, facts: f });
      let r: StartResult;
      try {
        // A run start's params stay what an older app sent; a retry is always a new launch.
        const view = method === 'sessions.start' && pane.mode === 'view';
        r =
          typeof method === 'string'
            ? await c.call(method, view ? { sessionId, mode: 'view' } : { sessionId })
            : await c.call('sessions.resolveConversationResume', method);
      } catch (error) {
        d.log('warn', 'terminal call failed', {
          sessionId,
          method: typeof method === 'string' ? method : 'sessions.resolveConversationResume',
          error,
        });
        return false;
      }
      if (!current(sessionId, pane)) return false;
      if (!r.ok) {
        if (r.prelude) writePaint(sessionId, r.prelude);
        releaseShow(sessionId, pane);
        d.log('info', 'start refused', { sessionId, reason: r.refusal.reason });
        return false;
      }
      if ('finished' in r) {
        const generation = d.store.generationOf(sessionId);
        pane.generation = generation;
        pane.endedGeneration = generation;
        writePaint(sessionId, r.prelude);
        releaseShow(sessionId, pane);
        showExit(sessionId, pane, r.finished.exitCode);
        return false;
      }
      if ('viewed' in r) {
        pane.viewed = true;
        writePaint(sessionId, r.prelude);
        releaseShow(sessionId, pane);
        showExit(sessionId, pane, r.viewed.exitCode);
        return false;
      }
      pane.viewed = false;
      // It shows a live program now, so a later server treats it like any other.
      pane.mode = 'run';
      // Before the history shows: the program is live, so what is typed under it must reach it.
      pane.generation = r.generation;
      if (r.prelude) writePaint(sessionId, r.prelude);
      releaseShow(sessionId, pane);
      return await attach(sessionId, pane, r.target, r.generation, APP_ATTACH_HISTORY_LINES);
    } finally {
      releaseShow(sessionId, pane);
      pane.starting = false;
    }
  }

  const wantsAttach = (pane: Pane, v: AppSessionView) =>
    v.status === 'running' &&
    v.runtime.spawn === 'live' &&
    !pane.retired &&
    !pane.starting &&
    v.runtime.generation !== pane.endedGeneration &&
    (!pane.link || pane.generation !== v.runtime.generation);

  return {
    /** A pane mounted; a remount in another window replaces the previous pane's link. */
    async start(m: Extract<WebviewToHost, { type: 'term:start' }>): Promise<void> {
      const complete = (attached: boolean) =>
        d.sendToOwner(m.sessionId, {
          type: 'term:attach-complete',
          sessionId: m.sessionId,
          attached,
        });
      if (!d.store.get(m.sessionId)) {
        complete(false);
        return;
      }
      panes.get(m.sessionId)?.link?.close();
      const known = controls.get(m.sessionId);
      if (known)
        for (const event of [known.control, ...known.asked.values()])
          if (event && (event.t !== 'asked' || event.until > Date.now()))
            tellControl(m.sessionId, event);
      const pane: Pane = {
        size: { cols: m.cols, rows: m.rows },
        owner: 'you',
        link: undefined,
        target: undefined,
        generation: null,
        endedGeneration: null,
        starting: false,
        heldShow: null,
        retired: false,
        exitShown: false,
        mode: m.mode === 'view' ? 'view' : 'run',
        viewed: false,
      };
      panes.set(m.sessionId, pane);
      const attached = await run(m.sessionId, pane);
      if (current(m.sessionId, pane)) complete(attached);
    },

    /** A person's Retry launch on an unconfirmed spawn; with no mounted pane, sessionsChanged attaches. */
    async retryLaunch(sessionId: string): Promise<void> {
      const pane = panes.get(sessionId);
      if (pane) {
        await run(sessionId, pane, 'sessions.retryLaunch');
        return;
      }
      const c = d.client();
      if (!c) return;
      try {
        await c.call('sessions.retryLaunch', { sessionId });
      } catch (error) {
        d.log('warn', 'sessions.retryLaunch failed', { sessionId, error });
      }
    },

    async resolveConversationResume(input: ResolveConversationResume): Promise<void> {
      const pane = panes.get(input.sessionId);
      if (pane) {
        await run(input.sessionId, pane, input);
        return;
      }
      try {
        await d.client()?.call('sessions.resolveConversationResume', input);
      } catch (error) {
        d.log('warn', 'sessions.resolveConversationResume failed', {
          sessionId: input.sessionId,
          error,
        });
      }
    },

    /**
     * Dropped, never buffered, in two cases: while C2 is down (D29), and before a start reply or
     * the store names a generation, when there is no program to type into.
     */
    input(sessionId: string, data: string): void {
      const known = [panes.get(sessionId)?.generation, d.store.generationOf(sessionId)].filter(
        (g): g is number => typeof g === 'number',
      );
      if (!known.length) return;
      d.client()?.notify('term.input', { sessionId, generation: Math.max(...known), data });
    },

    async submit(sessionId: string, data: string) {
      const generation = Math.max(
        panes.get(sessionId)?.generation ?? -1,
        d.store.generationOf(sessionId) ?? -1,
      );
      if (generation < 0) return 'unavailable' as const;
      const client = d.client();
      if (!client) return 'unavailable' as const;
      return client.call('term.submit', { sessionId, generation, data }).catch((error: unknown) => {
        if (error instanceof ServerCallError) {
          if (error.kind === 'protocol' && error.message === 'Method not found')
            return 'needs_update' as const;
          if (error.kind === 'disconnected' && !error.sent) return 'unavailable' as const;
        }
        return 'unknown' as const;
      });
    },

    sized(e: ServerEvents['term.size']): void {
      const pane = panes.get(e.sessionId);
      if (pane) {
        pane.size = e.size;
        pane.owner = e.owner.owner;
      }
      d.sendToOwner(e.sessionId, { type: 'term:size', ...e });
    },

    controlled({ sessionId, event }: ServerEvents['term.control']): void {
      const known: KnownControl = controls.get(sessionId) ?? { asked: new Map() };
      controls.set(sessionId, known);
      if (event.t === 'control') known.control = event;
      else if (event.until > Date.now()) known.asked.set(event.person, event);
      else known.asked.delete(event.person);
      tellControl(sessionId, event);
    },

    control(sessionId: string, command: ControlCommand): void {
      void d
        .client()
        ?.call('term.control', { sessionId, command })
        .catch((error: unknown) => d.log('warn', 'term.control failed', { sessionId, error }));
    },

    /** Without a server nobody is in control, and the next one may be too old to ever say so. */
    serverLost(): void {
      for (const [sessionId, { asked }] of controls) {
        for (const event of asked.values()) tellControl(sessionId, { ...event, until: 0 });
        tellControl(sessionId, { t: 'control', person: null, you: false });
      }
      controls.clear();
    },

    resize(sessionId: string, g: TermGeometry & { claim?: boolean }): void {
      const pane = panes.get(sessionId);
      if (pane) pane.size = { cols: g.cols, rows: g.rows };
      const { cols, rows, claim } = g;
      d.client()?.notify('term.resize', {
        sessionId,
        cols,
        rows,
        ...(claim === undefined ? {} : { claim }),
      });
    },

    facts(sessionId: string, f: DisplayFacts): void {
      facts.set(sessionId, f);
      d.client()?.notify('term.facts', { sessionId, facts: f });
    },

    /** The pane unmounted: detach only; the program keeps running in hc. */
    dispose(sessionId: string): void {
      const pane = panes.get(sessionId);
      panes.delete(sessionId);
      facts.delete(sessionId);
      pane?.link?.close();
    },

    /** Host-composed bytes (C7 ScrollbackPort.show), already in the server's ring. */
    show(sessionId: string, data: string): void {
      const held = panes.get(sessionId)?.heldShow;
      if (held) {
        held.push(data);
        return;
      }
      d.sendToOwner(sessionId, { type: 'term:data', sessionId, data });
    },

    sessionsChanged(prev: AppSessionView[], next: AppSessionView[]): void {
      const before = new Map(prev.map((s) => [s.id, s]));
      const after = new Map(next.map((s) => [s.id, s]));
      for (const [id, pane] of panes) {
        const v = after.get(id);
        if (!v) {
          pane.link?.close();
          panes.delete(id);
          continue;
        }
        const p = before.get(id);
        if (p && (p.restartSeq ?? 0) !== (v.restartSeq ?? 0)) {
          pane.retired = true;
          pane.link?.close();
          pane.link = undefined;
          continue;
        }
        if (p?.status === 'running' && v.status === 'exited') showExit(id, pane, v.exitCode);
        if (wantsAttach(pane, v)) void run(id, pane);
      }
    },

    /** Every (re)connect: the new server's attach needs each pane's size and facts. */
    serverConnected(): void {
      const c = d.client();
      if (!c) return;
      for (const [sessionId, pane] of panes) {
        if (pane.endedGeneration !== null && pane.generation === pane.endedGeneration) continue;
        if (pane.viewed) continue;
        if (!pane.link) {
          void run(sessionId, pane);
          continue;
        }
        if (pane.owner === 'you') c.notify('term.resize', { sessionId, ...pane.size });
        const f = facts.get(sessionId);
        if (f) c.notify('term.facts', { sessionId, facts: f });
      }
    },

    /** F10: history 0, so the scrollback already in the xterm isn't written twice. */
    hcReconnected(): void {
      for (const [sessionId, pane] of panes) {
        if (pane.link || !pane.target || pane.retired) continue;
        if (pane.endedGeneration !== null && pane.generation === pane.endedGeneration) continue;
        void attach(sessionId, pane, pane.target, pane.generation, 0);
      }
    },

    closeAll(): void {
      for (const pane of panes.values()) pane.link?.close();
      panes.clear();
    },
  };
}

export type TerminalHost = ReturnType<typeof createTerminalHost>;
