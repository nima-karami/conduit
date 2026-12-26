import { capStatusText } from '@conduit/workspace/agent-status-text';
import type { PermissionAnswer } from '@conduit/workspace/conduit-mcp/policy-types';
import type {
  OwnerPermissionView,
  PermissionAnswerResult,
  RequestsUiState,
  RequestView,
} from '@conduit/workspace/conduit-mcp/request-types';
import type { Session } from '@conduit/workspace/types';
import {
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { type DisplayHandle, useDisplayHandle } from '../messages/display-handle';
import { Loading } from '../motion/loading';
import { PermissionsRequestBody } from '../permissions/permissions-request-body';
import { summaryText } from '../requests/approval-card';
import type { PendingAskView } from '../requests/mcp-ask-store';
import { answeredRequestLabel, mmss, REQ_STR } from '../requests/request-strings';
import { RequestTypeIcon } from '../requests/request-type-icon';
import {
  ageLabel,
  applyFilters,
  type CardView,
  cardsOf,
  machineNamesOf,
  type RequestFilters,
  type RequestType,
  type SessionInfo,
  type ShowOnCards,
  type SortKey,
  sortRequests,
} from '../requests/request-view-model';

export interface NeedsYouPaneProps {
  requests: Pick<RequestsUiState, 'open' | 'ended'> | null;
  additionalOpen?: { count: number; rows: ReactNode };
  permissions?: readonly OwnerPermissionView[];
  asks?: readonly PendingAskView[];
  /** Why an empty list isn't known to be empty: the reason to show, or null where it shows above. */
  unknown?: string | null;
  onFocusApproval?(): void;
  onPermissionAnswer?(id: string, answer: PermissionAnswer): Promise<PermissionAnswerResult>;
  sessions: readonly Session[];
  spaceNames: ReadonlyMap<string, string>;
  sort: SortKey;
  filters: RequestFilters;
  show: ShowOnCards;
  onClearFilters(): void;
  menu: ReactNode;
  legendOpen: boolean;
  onCloseLegend(): void;
  onOpen(requestId: string): void;
  onOpenTerminal(sessionId: string): void;
  now: number;
  /** Bumped to switch the list to History (the return digest's "show"). */
  historySignal?: number;
  /** Selects and opens this row, once it is listed. A new object asks again. */
  focus?: { id: string } | undefined;
}

const ANNOUNCE_EVERY_MS = 5_000;
const ZWSP = String.fromCharCode(0x200b);
const SKELETON_ROWS = 3;
const TYPE_TEXT: Record<RequestType, string> = {
  approve: REQ_STR.needsPane.legendApprove,
  answer: REQ_STR.needsPane.legendAnswer,
  review: REQ_STR.needsPane.legendReview,
};

/** Coalesces arrivals to one announcement per interval; the first snapshot is not news. */
function useArrivalAnnouncer(requests: NeedsYouPaneProps['requests']): string {
  const [text, setText] = useState('');
  const seen = useRef<Set<string> | null>(null);
  const pending = useRef(0);
  const last = useRef(Number.NEGATIVE_INFINITY);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!requests) return;
    const ids = requests.open.map((r) => r.id);
    const before = seen.current;
    seen.current = new Set(ids);
    if (before === null) return;
    const n = ids.filter((id) => !before.has(id)).length;
    if (n <= 0) return;
    pending.current += n;
    const flush = () => {
      timer.current = null;
      const said = REQ_STR.needsPane.newRequests(pending.current);
      setText((cur) => (cur === said ? `${said}${ZWSP}` : said));
      pending.current = 0;
      last.current = Date.now();
    };
    const wait = last.current + ANNOUNCE_EVERY_MS - Date.now();
    if (wait <= 0) flush();
    else if (!timer.current) timer.current = setTimeout(flush, wait);
  }, [requests]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return text;
}

function filterNames(
  f: RequestFilters,
  sessions: ReadonlyMap<string, SessionInfo>,
  spaces: ReadonlyMap<string, string>,
  machines: ReadonlyMap<string, string>,
): string {
  const session = (id: string) => sessions.get(id)?.name ?? id;
  return [
    ...f.sessions.map(session),
    ...f.leads.map(session),
    ...f.spaces.map((id) => spaces.get(id) ?? id),
    ...f.types.map((t) => REQ_STR.typeWord[t]),
    ...f.machines.map((id) => machines.get(id) ?? id),
  ].join(', ');
}

function endedWord(r: RequestView, nameOf: DisplayHandle): string {
  switch (r.state) {
    case 'answered':
      return answeredRequestLabel(r);
    case 'expired':
      return REQ_STR.expired;
    case 'withdrawn':
      return r.requester === 'conduit' || r.withdrawnBy === 'conduit'
        ? REQ_STR.withdrawnByConduit
        : REQ_STR.withdrawnBy(nameOf(r.requester, r.remote?.machineName));
    case 'superseded':
      return REQ_STR.replaced;
    case 'resolved':
      return REQ_STR.clearedByItself;
    case 'orphaned':
      return REQ_STR.notDelivered;
    case 'open':
      throw new Error('an open request is not listed in History');
  }
}

function WhyChip({ why, now }: { why: CardView['whyNow']; now: number }): JSX.Element {
  switch (why.kind) {
    case 'waiting':
      return <span className="needs-chip needs-chip--waiting">{mmss(why.secondsLeft)}</span>;
    case 'urgent':
      return <span className="needs-chip needs-chip--urgent">{REQ_STR.urgent}</span>;
    case 'expires':
      // ageLabel measures elapsed time; mirroring the expiry instant around now turns it into time left.
      return (
        <span className="needs-chip">
          {REQ_STR.expires(ageLabel(new Date(2 * now - Date.parse(why.at)).toISOString(), now))}
        </span>
      );
    case 'tab':
      return <span className="needs-chip">{`⧉ ${REQ_STR.tabLines(why.lines)}`}</span>;
    case 'terminal':
      return <span className="needs-chip">{`›_ ${REQ_STR.inTerminal}`}</span>;
    case 'age':
      return <span className="needs-row__age">{why.label}</span>;
  }
}

export function NeedsYouPane(p: NeedsYouPaneProps): JSX.Element {
  const nameOf = useDisplayHandle();
  const { requests, sessions, spaceNames, sort, filters, show, now } = p;
  const baseId = useId();
  const [view, setView] = useState<'open' | 'history'>('open');
  useEffect(() => {
    if (p.historySignal) setView('history');
  }, [p.historySignal]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  useEffect(() => {
    if (!p.focus) return;
    setView('open');
    setActiveId(p.focus.id);
    setExpandedId(p.focus.id);
  }, [p.focus]);
  const announcement = useArrivalAnnouncer(requests);

  const sessionMap = new Map<string, SessionInfo>(
    sessions.map((s): [string, SessionInfo] => [
      s.id,
      { name: s.name, handle: s.mcpHandle ?? null },
    ]),
  );
  const additionalOpen = p.additionalOpen?.count ?? 0;
  const openTotal = (requests?.open.length ?? 0) + additionalOpen;
  const filterActive =
    filters.sessions.length +
      filters.leads.length +
      filters.spaces.length +
      filters.types.length +
      filters.machines.length >
    0;

  const { shown } = applyFilters(requests?.open ?? [], filters);
  const openSorted = sortRequests(shown, sort, sessionMap);
  const openCards = cardsOf(openSorted, { now, sessions: sessionMap, spaces: spaceNames, nameOf });
  const endedSorted = sortRequests(requests?.ended ?? [], 'newest', sessionMap);
  const endedCards = cardsOf(endedSorted, {
    now,
    sessions: sessionMap,
    spaces: spaceNames,
    nameOf,
  });

  const rows = view === 'open' ? openCards : endedCards;
  const activeIndex = Math.max(
    rows.findIndex((c) => c.id === activeId),
    0,
  );
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'h') {
      e.preventDefault();
      setView((v) => (v === 'open' ? 'history' : 'open'));
      setActiveId(null);
      return;
    }
    if (rows.length === 0) return;
    const go = (i: number) => {
      e.preventDefault();
      setActiveId(rows[i].id);
      document.getElementById(optionId(i))?.scrollIntoView({ block: 'nearest' });
    };
    if (k === 'ArrowDown' || k === 'j') go(Math.min(activeIndex + 1, rows.length - 1));
    else if (k === 'ArrowUp' || k === 'k') go(Math.max(activeIndex - 1, 0));
    else if (k === 'Home') go(0);
    else if (k === 'End') go(rows.length - 1);
    else if (k === 'Enter') {
      e.preventDefault();
      openRow(rows[activeIndex].id);
    } else if (k === 'o') {
      const sessionId = rows[activeIndex].sessionId;
      if (sessionId !== null) {
        e.preventDefault();
        p.onOpenTerminal(sessionId);
      }
    }
  };

  const openRow = (id: string) => {
    if (p.permissions?.some((r) => r.id === id))
      setExpandedId((current) => (current === id ? null : id));
    else p.onOpen(id);
  };
  const expanded = rows.some((row) => row.id === expandedId)
    ? p.permissions?.find((r) => r.id === expandedId)
    : undefined;
  const expandedAsk = p.asks?.find((ask) => ask.askId === expanded?.id);
  // Another machine's agent raises no ask here: its command and path arrive only in the title, after the tool id.
  const named = expanded && `${expanded.tool} · `;
  const carried =
    !expandedAsk && named && expanded.title.startsWith(named)
      ? expanded.title.slice(named.length)
      : null;

  const viewRow = (
    <div className="needs-viewrow">
      <div className="seg needs-seg" role="group" aria-label={REQ_STR.panelTitle}>
        <button
          type="button"
          className={
            view === 'open' ? 'seg__btn seg__btn--active needs-seg__btn' : 'seg__btn needs-seg__btn'
          }
          aria-pressed={view === 'open'}
          onClick={() => {
            setView('open');
            setActiveId(null);
          }}
        >
          {REQ_STR.open(openTotal)}
        </button>
        <button
          type="button"
          className={
            view === 'history'
              ? 'seg__btn seg__btn--active needs-seg__btn'
              : 'seg__btn needs-seg__btn'
          }
          aria-pressed={view === 'history'}
          onClick={() => {
            setView('history');
            setActiveId(null);
          }}
        >
          {REQ_STR.history}
        </button>
      </div>
      <span className="needs-sort">{REQ_STR.sort[sort]}</span>
      <span className="needs-viewrow__menu">{p.menu}</span>
    </div>
  );

  const filterBar = filterActive ? (
    <div className="needs-filterbar">
      <span className="needs-filterbar__text">
        {REQ_STR.needsPane.filtered(
          filterNames(filters, sessionMap, spaceNames, machineNamesOf(requests?.open ?? [])),
          shown.length,
          openTotal,
        )}
      </span>
      <button
        type="button"
        className="btn btn--sm needs-filterbar__clear"
        onClick={p.onClearFilters}
      >
        {REQ_STR.clear}
      </button>
    </div>
  ) : null;

  const legend = p.legendOpen ? (
    <section className="needs-legend" aria-label={REQ_STR.legend}>
      <h3 className="needs-legend__head">{REQ_STR.needsPane.legendAsked}</h3>
      {(['approve', 'answer', 'review'] as const).map((t) => (
        <div key={t} className="needs-legend__row needs-legend__row--type">
          <RequestTypeIcon type={t} label={REQ_STR.typeWord[t]} size={18} />
          <span className="needs-legend__name">{REQ_STR.typeWord[t]}</span>
          <span className="needs-legend__text">{TYPE_TEXT[t]}</span>
        </div>
      ))}
      <h3 className="needs-legend__head">{REQ_STR.needsPane.legendOpens}</h3>
      <div className="needs-legend__row">
        <span className="needs-legend__sample" />
        <span className="needs-legend__text">{REQ_STR.needsPane.markerPopup}</span>
      </div>
      <div className="needs-legend__row">
        <span className="needs-legend__sample">
          <span className="needs-chip">{`⧉ ${REQ_STR.tabLines(46)}`}</span>
        </span>
        <span className="needs-legend__text">{REQ_STR.needsPane.markerTab}</span>
      </div>
      <div className="needs-legend__row">
        <span className="needs-legend__sample">
          <span className="needs-chip">{`›_ ${REQ_STR.inTerminal}`}</span>
        </span>
        <span className="needs-legend__text">{REQ_STR.needsPane.markerTerminal}</span>
      </div>
      <h3 className="needs-legend__head">{REQ_STR.needsPane.legendAlso}</h3>
      <div className="needs-legend__row">
        <span className="needs-legend__sample">
          <span className="needs-conduit">{REQ_STR.conduit}</span>
        </span>
        <span className="needs-legend__text">{REQ_STR.needsPane.conduitMeaning}</span>
      </div>
      <div className="needs-legend__row">
        <span className="needs-legend__sample">
          <span className="needs-chip needs-chip--waiting">{mmss(58)}</span>
        </span>
        <span className="needs-legend__text">{REQ_STR.needsPane.waitingMeaning}</span>
      </div>
      <button type="button" className="btn btn--sm needs-legend__close" onClick={p.onCloseLegend}>
        {REQ_STR.needsPane.closeLegend}
      </button>
    </section>
  ) : null;

  let body: ReactNode;
  if (view === 'open' && additionalOpen && openCards.length === 0 && !filterActive) {
    body = null;
  } else if (requests === null) {
    body = null;
  } else if (view === 'open' && openTotal === 0 && p.unknown !== undefined) {
    body = p.unknown && (
      <div className="needs-empty">
        <p className="needs-empty__title">{p.unknown}</p>
      </div>
    );
  } else if (view === 'open' && openTotal === 0) {
    body = (
      <div className="needs-empty">
        <p className="needs-empty__title">
          {requests.ended.length === 0 ? REQ_STR.empty : REQ_STR.caughtUp}
        </p>
      </div>
    );
  } else if (view === 'open' && openCards.length === 0) {
    body = (
      <div className="needs-empty">
        <p className="needs-empty__title">{REQ_STR.filteredEmpty}</p>
        <button
          type="button"
          className="btn btn--sm needs-filterbar__clear"
          onClick={p.onClearFilters}
        >
          {REQ_STR.clear}
        </button>
      </div>
    );
  } else if (view === 'history' && endedCards.length === 0) {
    body = (
      <div className="needs-empty">
        <p className="needs-empty__text">{REQ_STR.needsPane.historyEmpty}</p>
      </div>
    );
  } else {
    body = (
      <div
        role="listbox"
        aria-label={view === 'open' ? REQ_STR.panelTitle : REQ_STR.history}
        aria-activedescendant={rows.length > 0 ? optionId(activeIndex) : undefined}
        tabIndex={0}
        className="needs-list"
        onKeyDown={onKeyDown}
      >
        {view === 'open'
          ? openCards.flatMap((c, i) => {
              const option = (
                <div
                  key={c.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === activeIndex}
                  aria-label={c.ariaName}
                  aria-description={
                    c.attendText && REQ_STR.agentSays(capStatusText(c.attendText, 300))
                  }
                  className={`needs-row${i === activeIndex ? ' needs-row--active' : ''}`}
                  onClick={() => {
                    setActiveId(c.id);
                    openRow(c.id);
                  }}
                >
                  <div className="needs-row__line">
                    <RequestTypeIcon
                      type={c.type}
                      conduit={c.conduit}
                      label={REQ_STR.typeWord[c.type]}
                      size={18}
                    />
                    <span className="needs-row__session">{c.sessionName}</span>
                    {c.handle !== '' && <span className="needs-row__handle">{c.handle}</span>}
                    <span className="needs-row__why">
                      <WhyChip why={c.whyNow} now={now} />
                    </span>
                  </div>
                  <div className="needs-row__line">
                    {c.conduit && <span className="needs-conduit">{REQ_STR.conduit}</span>}
                    <span className="needs-row__ask">{c.ask}</span>
                  </div>
                  {c.attendText && <AttendQuote text={c.attendText} />}
                  {detailsOf(c, show)}
                </div>
              );
              const heading =
                sort === 'session' && (i === 0 || openCards[i - 1].sessionId !== c.sessionId) ? (
                  <div key={`h-${c.id}`} role="presentation" className="needs-group">
                    {c.sessionName}
                  </div>
                ) : null;
              return heading ? [heading, option] : [option];
            })
          : endedCards.map((c, i) => {
              const r = endedSorted[i];
              return (
                <div
                  key={c.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === activeIndex}
                  aria-label={c.ariaName}
                  aria-description={
                    c.attendText && REQ_STR.agentSays(capStatusText(c.attendText, 300))
                  }
                  className={`needs-row${i === activeIndex ? ' needs-row--active' : ''}`}
                  onClick={() => {
                    setActiveId(c.id);
                    openRow(c.id);
                  }}
                >
                  <div className="needs-row__line">
                    <RequestTypeIcon
                      type={c.type}
                      conduit={c.conduit}
                      label={REQ_STR.typeWord[c.type]}
                      size={18}
                    />
                    <span className="needs-row__session">{c.sessionName}</span>
                    {c.handle !== '' && <span className="needs-row__handle">{c.handle}</span>}
                    <span className="needs-row__why">{endedWord(r, nameOf)}</span>
                  </div>
                  <div className="needs-row__line">
                    {c.conduit && <span className="needs-conduit">{REQ_STR.conduit}</span>}
                    <span className="needs-row__ask">{c.ask}</span>
                  </div>
                  {c.attendText && <AttendQuote text={c.attendText} />}
                </div>
              );
            })}
      </div>
    );
  }

  return (
    <div className="needs-pane">
      {viewRow}
      {filterBar}
      {legend}
      {view === 'open' && p.additionalOpen?.rows}
      {(body !== null || requests === null) && (
        <Loading ready={requests !== null} rows={SKELETON_ROWS}>
          {body}
        </Loading>
      )}
      {expanded && p.onPermissionAnswer && (
        <section
          className="needs-permission"
          aria-label={`Permission request from ${nameOf(expanded.requester, expanded.machine)}`}
        >
          <strong>Permission · {nameOf(expanded.requester, expanded.machine)}</strong>
          <p>{expandedAsk ? summaryText(expandedAsk.summary) : MCP_STR.ask.wants[expanded.tool]}</p>
          {carried && <code className="askcard__path">{carried}</code>}
          {expandedAsk && (
            <>
              {expandedAsk.summary.tool === 'attach_folder' && (
                <code className="askcard__path">{expandedAsk.summary.path}</code>
              )}
              {p.onFocusApproval && (
                <button type="button" className="btn btn--sm" onClick={p.onFocusApproval}>
                  Show approval card
                </button>
              )}
              <details>
                <summary>Raw arguments</summary>
                <pre>{JSON.stringify(expandedAsk.args, null, 2)}</pre>
              </details>
            </>
          )}
          <PermissionsRequestBody
            key={expanded.id}
            request={expanded}
            answer={p.onPermissionAnswer}
          />
        </section>
      )}
      <div className="needs-sr" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
}

function AttendQuote({ text }: { text: string }): JSX.Element {
  return (
    <div className="needs-quote needs-row__attend-text">
      <bdi>{text}</bdi>
    </div>
  );
}

/** Space, age and machine, each once: an age that is already the why-now chip is not repeated. */
function detailsOf(c: CardView, show: ShowOnCards): ReactNode {
  const parts = [
    show.space ? c.details.space : null,
    show.age && c.whyNow.kind !== 'age' ? c.details.age : null,
    show.machine || c.remote ? c.details.machine : null,
  ].filter((x): x is string => x !== null && x !== '');
  if (parts.length === 0) return null;
  return <div className="needs-row__details">{parts.join(' · ')}</div>;
}
