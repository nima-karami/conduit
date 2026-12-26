import { resolveAgentIcon } from '@conduit/workspace/agent-icon';
import { capStatusText } from '@conduit/workspace/agent-status-text';
import type { AttentionEntry } from '@conduit/workspace/attention';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { PendingLibraryChange } from '@conduit/workspace/network/pending-library-changes';
import type { Session } from '@conduit/workspace/types';
import { Book, LockKeyhole, MessageSquare, TriangleAlert } from 'lucide-react';
import {
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { LiveMark } from '../agent-marks/live-mark';
import { callsOn } from '../bridge';
import { shown } from '../dashboard/library/shown';
import { CLOUD_UNREACHABLE } from '../host/cloud-strings';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { useDisplayHandle } from '../messages/display-handle';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { machineRequests } from '../permissions/machine-requests';
import { requestAskFocus } from '../requests/mcp-ask-store';
import { openRequest, openSessionTerminal } from '../requests/request-open';
import {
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
import { AwayBanner } from './away-banner';
import { digestCounts } from './away-view-model';
import type { NeedsYouState } from './needs-you';
import { NeedsYouDigest } from './needs-you-digest';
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
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  useLayoutEffect(() => {
    if (document.activeElement !== frame.current) return;
    frame.current?.querySelector<HTMLElement>('.needs-list')?.focus({ preventScroll: true });
  }, [frame]);
  const { requests, presence } = needs;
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

  const [historySignal, setHistorySignal] = useState(0);
  const [dismissedTo, setDismissedTo] = useState(readDismissedDigest);
  const digest =
    requests && presence?.state === 'here' ? digestCounts({ ...requests, presence }) : null;
  const showDigest = digest !== null && digest.to !== dismissedTo;

  const menu = (
    <NeedsYouMenu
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

  return (
    <div className="needs-panel">
      {presence && <AwayBanner presence={presence} onBack={() => mcp.setAway(false, null)} />}
      {showDigest && (
        <NeedsYouDigest
          counts={digest}
          onDismiss={() => {
            writeDismissedDigest(digest.to);
            setDismissedTo(digest.to);
          }}
          onShowHistory={() => setHistorySignal((n) => n + 1)}
        />
      )}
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
          count: (accessRequests?.length ?? 0) + agentAttention.length + libraryApprovals.length,
          rows: (
            <>
              {accessRequests?.length ? (
                <AccessRequestInbox requests={accessRequests} confirmControl={confirmAccess} />
              ) : null}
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
              {agentAttention.map((entry) => {
                const name =
                  entry.agentStatus?.name ??
                  (entry.sessionId ? sessionInfo.get(entry.sessionId)?.name : undefined) ??
                  'Agent';
                const reason =
                  entry.kind === 'ask' && entry.handle
                    ? MCP_STR.ask.chipReason(nameOf(entry.handle))
                    : entry.kind === 'message' && entry.handle && entry.reason
                      ? MCP_STR.attention[entry.reason](nameOf(entry.handle))
                      : entry.agentStatus
                        ? capStatusText(entry.agentStatus.text, 300)
                        : (entry.detail ?? 'Needs you');
                const label = entry.kind === 'session' ? `${name} — ${reason}` : reason;
                const Icon =
                  entry.kind === 'ask'
                    ? LockKeyhole
                    : entry.kind === 'message'
                      ? MessageSquare
                      : TriangleAlert;
                const session = sessions.find((s) => s.id === entry.sessionId);
                return (
                  <button
                    key={entry.key}
                    type="button"
                    className="needs-agent"
                    data-attention-kind={entry.kind}
                    title={label}
                    aria-label={label}
                    onClick={() => {
                      onLeave();
                      onAgentAttention?.(entry);
                    }}
                  >
                    {session ? (
                      <LiveMark
                        icon={resolveAgentIcon({
                          session,
                          agents: [],
                          handle: entry.handle ?? undefined,
                        })}
                        state="needs_you"
                        size={20}
                        label=""
                      />
                    ) : (
                      <Icon size={14} aria-hidden />
                    )}
                    <span>{entry.kind === 'session' ? name : reason}</span>
                  </button>
                );
              })}
            </>
          ),
        }}
        historySignal={historySignal}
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
        menu={menu}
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

// Per viewer: which return digest this person already dismissed, so it isn't shown twice.
const DIGEST_KEY = 'conduit.needsYou.digestDismissed';
function readDismissedDigest(): string | null {
  try {
    return localStorage.getItem(DIGEST_KEY);
  } catch {
    return null;
  }
}
function writeDismissedDigest(to: string): void {
  try {
    localStorage.setItem(DIGEST_KEY, to);
  } catch {
    // Storage can be unavailable; the digest then hides only for this visit.
  }
}
