import { capStatusText } from '@conduit/workspace/agent-status-text';
import type { AttentionEntry } from '@conduit/workspace/attention';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { PendingLibraryChange } from '@conduit/workspace/network/pending-library-changes';
import type { Session } from '@conduit/workspace/types';
import { Book, Check, MessageSquare, Shield, TriangleAlert, X } from 'lucide-react';
import {
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { callsOn } from '../bridge';
import { shown } from '../dashboard/library/shown';
import { CLOUD_UNREACHABLE } from '../host/cloud-strings';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { threadTitle } from '../messages/conduit-mcp-view-model';
import { useDisplayHandle } from '../messages/display-handle';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { isMachineAway } from '../messages/use-conduit-mcp';
import {
  getErrorHistory,
  getErrorNews,
  readErrorNews,
  subscribeErrorNews,
} from '../overlays/toast-store';
import { machineRequests } from '../permissions/machine-requests';
import { requestAskFocus } from '../requests/mcp-ask-store';
import { openRequest, openSessionTerminal } from '../requests/request-open';
import {
  ageLabel,
  filterOptions,
  NO_FILTERS,
  type RequestFilters,
  type SessionInfo,
} from '../requests/request-view-model';
import {
  AccessRequestInbox,
  type AskAccessConfirmation,
  type IncomingAccessRequests,
} from '../sharing/access-request-inbox';
import { NetworkStoreContext } from '../shell/seams';
import { AttentionRow } from './attention-row';
import { canMarkAll, markAllRead } from './marks';
import type { NeedsYouState } from './needs-you';
import { NeedsYouMenu } from './needs-you-menu';
import { NeedsYouPane } from './needs-you-pane';
import { useNeedsYouView } from './needs-you-view-store';

const noNetwork = () => () => {};

export interface NeedsYouProps {
  needs: NeedsYouState;
  mcp: ConduitMcpApi;
  sessions: readonly Session[];
  spaceNames: ReadonlyMap<string, string>;
  accessRequests?: IncomingAccessRequests | undefined;
  agentAttention?: readonly AttentionEntry[];
  onAgentAttention?(entry: AttentionEntry): void;
  libraryApprovals?: readonly PendingLibraryChange[] | undefined;
  onLibraryApproval?(entry: PendingLibraryChange): void;
  confirmAccess?: AskAccessConfirmation | undefined;
  focus?: { id: string } | undefined;
}

export function NeedsYouList({
  needs,
  mcp,
  sessions,
  spaceNames,
  accessRequests,
  agentAttention = [],
  onAgentAttention,
  libraryApprovals = [],
  onLibraryApproval,
  confirmAccess,
  focus,
  frame,
  onLeave,
}: NeedsYouProps & {
  /** Has the keyboard until the list is here. */
  frame: RefObject<HTMLElement | null>;
  onLeave: () => void;
}) {
  const nameOf = useDisplayHandle();
  // The list's own stories and tests have no network at all, which is not a lost one.
  const network = useContext(NetworkStoreContext);
  const status = useSyncExternalStore(
    network?.subscribe ?? noNetwork,
    () => network?.status(),
    () => network?.status(),
  );
  const unknown = status === 'offline' ? CLOUD_UNREACHABLE : needs.error ? null : undefined;
  const [view, setView] = useNeedsYouView();
  // Filters are per visit: a remount starts unfiltered.
  const [filters, setFilters] = useState<RequestFilters>(NO_FILTERS);
  const [legendOpen, setLegendOpen] = useState(false);
  const errors = useSyncExternalStore(subscribeErrorNews, getErrorNews);
  const readErrors = useSyncExternalStore(subscribeErrorNews, getErrorHistory);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useLayoutEffect(() => {
    if (document.activeElement !== frame.current) return;
    const control =
      frame.current?.querySelector<HTMLElement>('.needs-list') ??
      frame.current?.querySelector<HTMLElement>('.attention-row__open') ??
      frame.current?.querySelector<HTMLElement>('[role="toolbar"] button');
    control?.focus({ preventScroll: true });
  }, [frame]);
  const { requests } = needs;
  const sessionInfo = useMemo(
    () =>
      new Map<string, SessionInfo>(
        sessions.map((s): [string, SessionInfo] => [
          s.id,
          { name: s.name, handle: s.mcpHandle ?? null },
        ]),
      ),
    [sessions],
  );

  const menu = (mode: 'sort' | 'options') => (
    <NeedsYouMenu
      mode={mode}
      sort={view.sort}
      onSort={(sort) => setView({ ...view, sort })}
      filters={filters}
      onFilters={setFilters}
      options={filterOptions(requests?.open ?? [], {
        sessions: sessionInfo,
        spaces: spaceNames,
        nameOf,
      })}
      show={view.show}
      onShow={(show) => setView({ ...view, show })}
      onLegend={() => setLegendOpen(true)}
    />
  );

  const threadsById = new Map(mcp.state?.threads.map((thread) => [thread.threadId, thread]));
  const attentionById = new Map(mcp.state?.attention.map((item) => [item.id, item]));
  const sessionsById = new Map(sessions.map((session) => [session.id, session]));
  const timeOf = (entry: AttentionEntry) =>
    threadsById.get(entry.threadId ?? '')?.lastAt ?? attentionById.get(entry.key)?.at;
  const renderEntry = (entry: AttentionEntry, history = false) => {
    const thread = threadsById.get(entry.threadId ?? '');
    const session = sessionsById.get(entry.sessionId ?? '');
    const name =
      (thread && threadTitle(thread)) ?? entry.agentStatus?.name ?? session?.name ?? 'Agent';
    const reason =
      entry.kind === 'ask' && entry.handle
        ? MCP_STR.ask.chipReason(nameOf(entry.handle))
        : entry.kind === 'message' && entry.handle && entry.reason
          ? MCP_STR.attention[entry.reason](nameOf(entry.handle))
          : entry.agentStatus
            ? capStatusText(entry.agentStatus.text, 300)
            : (entry.detail ?? 'Needs you');
    const label = entry.kind === 'session' || history ? `${name} — ${reason}` : reason;
    const Icon = entry.finished
      ? Check
      : entry.kind === 'ask'
        ? Shield
        : entry.kind === 'message' || entry.news
          ? MessageSquare
          : TriangleAlert;
    const tone = history
      ? 'history'
      : entry.finished
        ? 'finished'
        : entry.news
          ? 'message'
          : 'needs';
    const { machine } = split(entry.sessionId ?? entry.threadId ?? entry.key);
    const machineName =
      machine === null
        ? 'This computer'
        : network?.directory()?.machines.find((item) => item.id === machine)?.name;
    const space = session?.projectId ? spaceNames.get(session.projectId) : undefined;
    const place = [
      view.show.space ? space : null,
      view.show.machine || !space || !view.show.space ? machineName : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const at = timeOf(entry);
    return (
      <AttentionRow
        key={entry.key}
        entry={entry}
        name={name}
        detail={thread?.firstLine || reason}
        label={label}
        history={history}
        place={place}
        time={
          at ? (
            <time dateTime={at}>{ageLabel(at, now)}</time>
          ) : session ? (
            ageLabel(new Date(session.lastActiveAt).toISOString(), now)
          ) : undefined
        }
        offline={isMachineAway(machine)}
        muted={
          (entry.sessionId !== null && mcp.state?.quiet?.sessions[entry.sessionId] === 'muted') ||
          (entry.threadId !== null && mcp.state?.quiet?.threads[entry.threadId] === 'muted')
        }
        onOpen={() => {
          onLeave();
          onAgentAttention?.(entry);
        }}
        icon={<Icon size={16} className={`needs-row-icon needs-row-icon--${tone}`} aria-hidden />}
      />
    );
  };
  const news = agentAttention.filter((entry) => entry.news);
  const newsTime = (entry: AttentionEntry) => {
    const time = timeOf(entry);
    return time ? Date.parse(time) : (sessionsById.get(entry.sessionId ?? '')?.lastActiveAt ?? 0);
  };
  news.sort((a, b) => {
    if (view.sort === 'session')
      return (a.agentStatus?.name ?? sessionsById.get(a.sessionId ?? '')?.name ?? '').localeCompare(
        b.agentStatus?.name ?? sessionsById.get(b.sessionId ?? '')?.name ?? '',
      );
    return view.sort === 'oldest' ? newsTime(a) - newsTime(b) : newsTime(b) - newsTime(a);
  });
  const finishedHistory = sessions
    .filter(
      (session) =>
        (session.completions ?? 0) > 0 &&
        (session.seenCompletions ?? 0) >= (session.completions ?? 0) &&
        !agentAttention.some((entry) => entry.sessionId === session.id),
    )
    .map((session) =>
      renderEntry(
        {
          key: `finished:${session.id}`,
          kind: 'session',
          sessionId: session.id,
          threadId: null,
          reason: null,
          handle: null,
          finished: true,
          detail: 'Finished',
        },
        true,
      ),
    );
  const readThreads = mcp.state?.threads.filter((thread) => !thread.unreadForYou) ?? [];
  const renderError = ({ id, message, code, at, read }: (typeof errors)[number]) => (
    <AttentionRow
      key={id}
      entry={{
        key: id,
        kind: 'message',
        sessionId: null,
        threadId: null,
        reason: null,
        handle: null,
      }}
      icon={
        <X
          size={16}
          className={`needs-row-icon needs-row-icon--${read ? 'history' : 'error'}`}
          aria-hidden
        />
      }
      name={code ?? 'Failed action'}
      detail={message}
      label={code ? `${code}, ${message}` : message}
      time={ageLabel(new Date(at).toISOString(), now)}
      history={read}
      onOpen={() => {
        readErrorNews([id]);
      }}
      onRead={() => {
        readErrorNews([id]);
      }}
    />
  );
  return (
    <div className="needs-panel">
      {needs.error && (
        <div className="needs-panel__error" role="alert">
          Could not load permission requests.{' '}
          <button type="button" className="btn btn--sm" onClick={needs.retry}>
            Retry
          </button>
        </div>
      )}
      <NeedsYouPane
        {...(unknown !== undefined && { unknown })}
        additionalOpen={{
          count:
            (accessRequests?.length ?? 0) +
            agentAttention.length -
            news.length +
            libraryApprovals.length,
          rows: (
            <>
              {libraryApprovals.map((entry) => {
                const title = shown(entry.title);
                const label = entry.networkName ? `${title} — ${shown(entry.networkName)}` : title;
                return (
                  <button
                    key={`${entry.network}/${entry.id}`}
                    type="button"
                    className="needs-agent"
                    data-attention-kind="library"
                    title={label}
                    onClick={() => {
                      onLeave();
                      onLibraryApproval?.(entry);
                    }}
                  >
                    <Book size={14} aria-hidden />
                    <span className="needs-library-title">{label}</span>
                  </button>
                );
              })}
              {agentAttention.filter((entry) => !entry.news).map((entry) => renderEntry(entry))}
              {!!accessRequests?.length && (
                <AccessRequestInbox
                  requests={accessRequests}
                  confirmControl={confirmAccess}
                  now={now}
                />
              )}
            </>
          ),
        }}
        bell
        news={
          news.length + errors.length > 0 ? (
            <div
              className="needs-news"
              data-has-needs={
                Boolean(
                  requests?.open.length ||
                    accessRequests?.length ||
                    libraryApprovals.length ||
                    agentAttention.some((entry) => !entry.news),
                ) || undefined
              }
            >
              {news.map((entry) => renderEntry(entry))}
              {errors.map(renderError)}
            </div>
          ) : undefined
        }
        historyRows={[
          ...finishedHistory,
          ...readErrors.map(renderError),
          ...readThreads.map((thread) =>
            renderEntry(
              {
                key: thread.threadId,
                kind: 'message',
                sessionId: null,
                threadId: thread.threadId,
                reason: 'message-to-you',
                handle: null,
                detail: 'Read',
              },
              true,
            ),
          ),
        ]}
        onMarkAll={canMarkAll() ? () => markAllRead() : undefined}
        focus={focus}
        requests={requests}
        permissions={needs.permissions}
        asks={needs.asks}
        onFocusApproval={() => {
          onLeave();
          requestAskFocus();
        }}
        onPermissionAnswer={async (id, answer) => {
          const at = split(id);
          const api = at.machine === null ? mcp : machineRequests(callsOn(at.machine).permissions);
          const result = await api.answerPermission(at.id, answer);
          needs.reload();
          return result;
        }}
        sessions={sessions}
        spaceNames={spaceNames}
        sort={view.sort}
        filters={filters}
        show={view.show}
        onClearFilters={() => setFilters(NO_FILTERS)}
        menu={menu('options')}
        sortMenu={menu('sort')}
        legendOpen={legendOpen}
        onCloseLegend={() => setLegendOpen(false)}
        onOpen={(id) => {
          onLeave();
          openRequest(id);
        }}
        onOpenTerminal={(sid) => {
          onLeave();
          openSessionTerminal(sid);
        }}
        now={now}
      />
    </div>
  );
}
