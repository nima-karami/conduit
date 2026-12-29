import { type AttentionEntry, projectNeedsYou, requestsShown } from '@conduit/workspace/attention';
import type {
  OwnerPermissionView,
  RequestView,
} from '@conduit/workspace/conduit-mcp/request-types';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { WaitingMachine } from '@conduit/workspace/network/agent-alerts';
import { Bell } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { callsOn, isBrowserShell, personAsks, subscribe } from '../bridge';
import { Popover } from '../components/popover';
import { pressedAfresh } from '../components/pressed-afresh';
import { mapShape } from '../host/qualify-message';
import { MCP_FIRST } from '../messages/mcp-first-strings';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useSurface } from '../motion/surfaces';
import { useSwing } from '../motion/swing';
import { hasEverything } from '../on-demand';
import { onDemandView } from '../on-demand-view';
import { getErrorNews, subscribeErrorNews } from '../overlays/toast-store';
import { machineRequests } from '../permissions/machine-requests';
import { readPermissions, useOwnerPermissions } from '../permissions/use-owner-permissions';
import { useAsks } from '../requests/mcp-ask-store';
import { REQ_STR } from '../requests/request-strings';
import type { MachineRef } from '../settings/settings-target';
import type { AskAccessConfirmation } from '../sharing/access-request-inbox';
import { BAR_INSET, BarOutline, barMenuSurface, hangFromBar } from '../shell/bar-menu';
import { whenIdle } from '../when-idle';
import type { NeedsYouProps } from './needs-you-list';
import './needs-you.css';
import { Waiting } from '../loading/loading';
import { log } from '../log';

const loadList = () => import('./needs-you-list').then((m) => m.NeedsYouList);
const NeedsYouList = onDemandView(loadList, () => (
  <Waiting kind="rows" label="Loading requests" room={162} />
));
const ConfirmAccess = onDemandView(() =>
  import('../sharing/confirm-control').then(({ ConfirmControl }) => ConfirmControl),
);

/** Loads the list before it is asked for. That it can't be is what the list says itself. */
function useListAhead(open: boolean): void {
  useEffect(() => {
    if (hasEverything()) return;
    const load = () =>
      void loadList().catch(() => {
        // The list says so itself once it is opened.
      });
    if (!open) return whenIdle(load);
    load();
  }, [open]);
}

const DIALOG_WIDTH = 380;
/** The phone has no bar to hang from (../shell/window-size.ts). */
const PHONE_MAX_WIDTH = 599;

const NONE_WAITING: readonly WaitingMachine[] = [];

/**
 * What the bell counts and the list shows, from one place so the two can't differ. `waiting` and
 * `asked` are the directory's counts of open questions; a change in either reads the lists again.
 *
 * A read opens a channel that then stays, so a machine is asked only while the list is `open`, for
 * History, or while the directory says something there waits. `asking` names the machines with an
 * agent that needs you: that agent's own permission request is in no count.
 */
export function useNeedsYou(
  mcp: ConduitMcpApi,
  machines: readonly MachineRef[] = [],
  waiting: readonly WaitingMachine[] = NONE_WAITING,
  asked = '',
  { open = false, asking = '' }: { open?: boolean; asking?: string } = {},
) {
  const requests = mcp.state?.requests ?? null;
  const browser = isBrowserShell();
  const asks = useAsks();
  const [revision, setRevision] = useState(0);
  const {
    rows: local,
    error,
    retry,
  } = useOwnerPermissions(
    mcp,
    `${asks.map((a) => a.askId).join(',')}:${revision}:${requests?.open.length ?? 0}:${requests?.ended.length ?? 0}`,
    !browser,
  );
  const counted = waiting.map((w) => `${w.machine}:${w.questions}`).join();
  const busy = new Set([...asking.split(','), ...waiting.map((w) => w.machine)]);
  const others = useMachineRequests(
    machines,
    `${revision}:${counted}:${asked}`,
    waiting,
    machines
      .filter(
        (m) => (m.state === 'up' || m.state === 'degraded') && (open || busy.has(m.machineId)),
      )
      .map((m) => m.machineId)
      .sort()
      .join(),
  );
  // A request of another machine's agent is in no list the window is told about, only in this one.
  useEffect(
    () =>
      subscribe((event, from) => {
        if (!from && event.type === 'permissions:changed' && event.revs.requests)
          setRevision((n) => n + 1);
      }),
    [],
  );
  const quiet = mcp.state?.quiet;
  return useMemo(() => {
    const rows = [...local, ...others.rows];
    const views = rows.map(permissionView);
    // Here, so that the count and the list leave out the same ones.
    const asked = requests && requestsShown(requests.open, quiet, Date.now());
    return {
      requests:
        requests || (browser && (!others.loading || views.length > 0))
          ? {
              open: [...(asked ?? []), ...views.filter((r) => r.state === 'open')],
              ended: [...(requests?.ended ?? []), ...views.filter((r) => r.state !== 'open')],
            }
          : null,
      permissions: rows,
      /** The directory's number stands for questions a machine's list doesn't show yet. */
      elsewhere: waiting.reduce((sum, w) => sum + others.unlisted(w), 0),
      asks,
      error: error || others.error,
      retry: () => {
        for (const { machineId } of machines) personAsks(machineId);
        retry();
        setRevision((n) => n + 1);
      },
      reload: () => setRevision((n) => n + 1),
    };
  }, [requests, quiet, browser, local, others, asks, error, retry, waiting, machines]);
}
export type NeedsYouState = ReturnType<typeof useNeedsYou>;

export function projectBellNeeds({
  needs,
  accessRequests,
  libraryApprovals,
  agentAttention = [],
}: NeedsYouProps) {
  const requests = needs.requests?.open ?? [];
  const requestIds = new Set(requests.map(({ id }) => id));
  const approvals = agentAttention.filter(
    ({ kind, key }) => kind === 'ask' && !requestIds.has(key.slice('ask:'.length)),
  );
  const projected = projectNeedsYou({
    requests,
    requestSession: ({ session }) => session,
    accessCount: accessRequests?.length ?? 0,
    libraryCount: libraryApprovals?.length ?? 0,
    approvals,
    approvalCount: approvals.length + (needs.elsewhere ?? 0),
    messages: agentAttention.filter(({ kind }) => kind === 'message'),
    agents: agentAttention.filter(({ kind }) => kind === 'session'),
  });
  return { ...projected, ...bellSummary(projected) };
}

/** The bell's two groups. News alone gives a dot without a number. */
function bellSummary({ rows, count }: { rows: AttentionEntry[]; count: number }) {
  const news = rows.filter((row) => row.news);
  return {
    needs: rows.filter((row) => !row.news),
    news,
    count,
    dot: count === 0 && news.length > 0,
  };
}

/** The bell and, under it, everything that waits for you (UX §5). Only a person opens it. */
export function NeedsYou({
  open,
  onOpenChange,
  ...list
}: NeedsYouProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const bell = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [confirm, setConfirm] = useState<{
    id: string;
    question: Parameters<AskAccessConfirmation>[1];
  } | null>(null);
  const confirmAccess = useCallback<AskAccessConfirmation>((id, question) => {
    setConfirm({ id, question });
  }, []);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  /** Where it hangs from the app bar; null where there is none to hang from. */
  const [hung, setHung] = useState<{ x: number; y: number } | null>(null);
  const bellMark = useRef<HTMLSpanElement>(null);
  useListAhead(open);
  const { needs, news, count, dot: hasNews } = projectBellNeeds(list);
  const errors = useSyncExternalStore(subscribeErrorNews, getErrorNews);
  const dot = hasNews || (count === 0 && errors.length > 0);
  const urgent = list.needs.requests?.open.some((r) => r.waiting || r.priority === 'urgent');
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  useLayoutEffect(() => {
    const control = open ? bell.current : null;
    setAnchor(control?.getBoundingClientRect() ?? null);
    setHung(
      control && window.innerWidth > PHONE_MAX_WIDTH
        ? hangFromBar(control, Math.min(DIALOG_WIDTH, window.innerWidth - 16))
        : null,
    );
  }, [open]);
  useSurface(frame, anchor && hung ? barMenuSurface('needs', () => bell.current) : null);
  useSwing(bellMark, count);
  useLayoutEffect(() => {
    if (!anchor) return;
    const panel = frame.current?.querySelector<HTMLElement>('.needs-panel');
    if (panel) panel.scrollTop = 0;
    const rows =
      frame.current?.querySelector<HTMLElement>('.needs-list') ??
      frame.current?.querySelector<HTMLElement>('.attention-row__open') ??
      frame.current?.querySelector<HTMLElement>('[role="toolbar"] button');
    (rows ?? frame.current)?.focus({ preventScroll: true });
  }, [anchor]);

  const label =
    count > 0
      ? `${REQ_STR.panelTitle}, ${count}`
      : dot
        ? `${REQ_STR.panelTitle}, unread news`
        : REQ_STR.panelTitle;
  return (
    <>
      <button
        ref={bell}
        type="button"
        className="needs-bell"
        title={REQ_STR.panelTitle}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onMouseDown={(e) => pressedAfresh(e.currentTarget)}
        onClick={() => onOpenChange(!open)}
      >
        <span ref={bellMark} className="needs-bell__mark">
          <Bell size={15} aria-hidden />
        </span>
        {count > 0 && (
          <span
            className={`topbar__badge${urgent ? ' topbar__badge--urgent' : ''}`}
            aria-hidden="true"
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
        {dot && <span className="needs-bell__dot" aria-hidden="true" />}
      </button>
      {anchor && (
        <Popover
          ref={frame}
          // Hung from the bar it registers itself, above.
          surface={hung ? null : undefined}
          className={hung ? 'needs-dialog bar-hung bar-hung--down' : 'needs-dialog'}
          role="dialog"
          aria-label={REQ_STR.panelTitle}
          tabIndex={-1}
          {...(hung ? { at: hung } : { anchor })}
          stays
          triggerRef={bell}
          onKeyDown={(event) => {
            if (
              event.defaultPrevented ||
              event.target !== event.currentTarget ||
              !event.shiftKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              event.key.toLowerCase() !== 'e'
            )
              return;
            event.preventDefault();
            void import('./marks')
              .then(({ markAllRead }) => markAllRead())
              .catch((error) => log.error('attention', 'could not load mark all read', { error }));
          }}
          onClose={close}
          onEscape={() => {
            close();
            bell.current?.focus();
          }}
        >
          {hung && <BarOutline end={BAR_INSET} />}
          <NeedsYouList
            {...list}
            agentAttention={[...needs, ...news]}
            confirmAccess={confirmAccess}
            frame={frame}
            onLeave={() => {
              close();
              bell.current?.focus();
            }}
          />
        </Popover>
      )}
      {confirm && list.accessRequests?.some(({ id }) => id === confirm.id) && (
        <ConfirmAccess {...confirm.question} onClose={() => setConfirm(null)} />
      )}
    </>
  );
}

function permissionView(r: OwnerPermissionView): RequestView {
  return {
    id: r.id,
    origin: r.machine,
    ...(split(r.id).machine && {
      remote: { machineName: r.machine },
    }),
    source: 'policy',
    kind: 'attend',
    requester: r.requester,
    session: r.sessionId,
    space: r.space,
    lead: r.lead,
    machine: r.machine,
    title: MCP_FIRST.wants[r.tool],
    body: '',
    options: [],
    multi: false,
    draft: null,
    thread: null,
    messageId: null,
    blocked: 'permission',
    priority: 'normal',
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    default: null,
    contentKey: r.id,
    state: r.state,
    endedAt: r.endedAt,
    answer: null,
    answeredOn: r.answeredOn,
    withdrawnBy: r.state === 'withdrawn' ? 'conduit' : null,
    withdrawReason: r.withdrawReason,
    supersededBy: null,
    deliveredAt: null,
    permission: null,
    waiting: r.state === 'open',
    waitingUntil: r.expiresAt,
  };
}

function useMachineRequests(
  machines: readonly MachineRef[],
  revision: string,
  waiting: readonly WaitingMachine[],
  /** The machines to read, joined: directory activity is frequent, and only a change here reads. */
  ids: string,
) {
  /** `asked` is the directory's number when the read began: a later rise is not in `rows`. */
  const [pages, setPages] = useState(
    new Map<string, { rows: OwnerPermissionView[]; asked: number } | 'away' | null>(),
  );
  /** Reads a machine whose last read found it away once more. */
  const retryAway = useRef(() => {});
  const latest = useRef(waiting);
  latest.current = waiting;
  useEffect(() => {
    void revision;
    const versions = new Map<string, number>();
    const away = new Set<string>();
    const refresh = (machine: string) => {
      const version = (versions.get(machine) ?? 0) + 1;
      versions.set(machine, version);
      const asked = latest.current.find((w) => w.machine === machine)?.questions ?? 0;
      let unreachable = false;
      const publish = (rows: OwnerPermissionView[] | null) => {
        if (versions.get(machine) !== version) return;
        if (!rows && unreachable) away.add(machine);
        setPages((current) =>
          new Map(current).set(machine, rows ? { rows, asked } : unreachable ? 'away' : null),
        );
      };
      const api = machineRequests(async (op) => {
        const reply = await callsOn(machine).permissions(op);
        unreachable = !reply.ok && reply.error === 'peer_unreachable';
        return reply;
      });
      void readPermissions(api.getOwnerPermissions).then(publish, () => publish(null));
    };
    const online = ids ? ids.split(',') : [];
    setPages((current) => new Map([...current].filter(([id]) => online.includes(id))));
    for (const machine of online) refresh(machine);
    retryAway.current = () => {
      for (const machine of away) {
        away.delete(machine);
        refresh(machine);
      }
    };
    const stop = subscribe((event, from) => {
      if (from && versions.has(from) && event.type === 'permissions:changed' && event.revs.requests)
        refresh(from);
    });
    return () => {
      versions.clear();
      stop();
    };
  }, [ids, revision]);
  // An engine that restarts stays listed as online, so no other change here asks it again. The next
  // directory does; until one does, its number in the directory stands for it.
  useEffect(() => {
    void machines;
    retryAway.current();
  }, [machines]);
  return useMemo(() => {
    const rows: OwnerPermissionView[] = [];
    let error = false;
    let loading = false;
    const read = new Set(ids.split(','));
    for (const { machineId, name } of machines) {
      if (!read.has(machineId)) continue;
      const page = pages.get(machineId);
      if (page === null) error = true;
      if (page === undefined) loading = true;
      for (const row of page && page !== 'away' ? page.rows : [])
        rows.push({
          ...row,
          id: qualify(machineId, row.id),
          sessionId: row.sessionId && qualify(machineId, row.sessionId),
          lead: row.lead && qualify(machineId, row.lead),
          requester: mapShape(row.requester, 'handle', (handle) => qualify(machineId, handle)),
          machine: name,
        });
    }
    const unlisted = ({ machine, questions }: WaitingMachine) => {
      const page = pages.get(machine);
      if (!page || page === 'away') return questions;
      if (page.asked >= questions) return 0;
      // Only another machine's agent has no session in the list, and those are what is counted.
      const listed = page.rows.filter((r) => r.state === 'open' && r.sessionId === null).length;
      return Math.max(0, questions - listed);
    };
    return { rows, error, loading, unlisted };
  }, [machines, pages, ids]);
}
