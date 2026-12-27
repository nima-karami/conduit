import { agentIconKindFromText, resolveAgentIcon } from '@conduit/workspace/agent-icon';
import { needsSetup } from '@conduit/workspace/conduit-mcp/install-types';
import { type Handle, HUMAN_HANDLE } from '@conduit/workspace/conduit-mcp/types';
import type { McpThreadSummary, McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import type { SpaceSelection } from '@conduit/workspace/sidebar-state';
import type { Session } from '@conduit/workspace/types';
import { Bot, Mail } from 'lucide-react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { LiveMark, MARK_WORDS, type MarkState, ProgramMark } from '../agent-marks/live-mark';
import { useMarkStateOf } from '../agent-marks/use-mark-state';
import { isBrowserShell, mcpInstallStatus, onMcpInstallChanged } from '../bridge';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { EmptyState } from '../components/empty-state';
import { IconChevron, IconClose, IconPlus, IconWarning } from '../icons';
import { Loading } from '../loading/loading';
import { log } from '../log';
import { useSlidingFill } from '../motion/sliding-fill';
import { relativeTime } from '../relative-time';
import { MCP_STR } from './conduit-mcp-strings';
import {
  type ComposeTarget,
  composeTargets,
  newMessageCount,
  recipientName,
  threadAccessibleName,
  threadTitle,
  visibleThreads,
} from './conduit-mcp-view-model';
import { useDisplayHandle } from './display-handle';
import { MessageCompose } from './message-compose';
import { MessageThread } from './message-thread';
import { type MessagesFilter, NO_AGENT, scopeMessageThreads } from './messages-scope';
import type { MailReceipt, QueuePersonMail } from './person-mail-status';
import type { ConduitMcpApi } from './use-conduit-mcp';
import '../components/loading-places.css';

export interface MessagesPaneProps {
  api: ConduitMcpApi;
  sessions: readonly Session[];
  networkTargets?: readonly ComposeTarget[];
  queuePersonMail?: QueuePersonMail;
  mailReceipts?: readonly MailReceipt[];
  dismissMailReceipt?(id: string): void;
  /** Undefined until the picked agent's machine reports. Null is the explicit unfiltered scope. */
  filterHandle: MessagesFilter | undefined;
  /** The picked agent's machine while it can't report. */
  offlineMachine?: string;
  onFilterHandleChange(handle: Handle | null): void;
  onOpenSettings(): void;
  initialThreadId: string | null;
  initialRecipient?: Handle;
  selection: SpaceSelection;
  spaceName: string | null;
  selectedAgentHandle: Handle | null;
}

/** §10: one summary per 5 s at most, so a burst of agent traffic is one announcement. */
const ANNOUNCE_EVERY_MS = 5_000;
const ZWSP = String.fromCharCode(0x200b);
const STAMP = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

type View =
  | { t: 'list' }
  | { t: 'thread'; threadId: string }
  | { t: 'compose'; replyTo: { threadId: string; to: Handle[] } | null; to?: Handle; back: View };

/**
 * The polite live region's text: new-message counts, throttled (§10). A repeat of the text on
 * screen alternates a zero-width suffix, so the region still mutates and is read again.
 */
function useNewMessageAnnouncer(state: McpUiState | null): string {
  const [text, setText] = useState('');
  const prev = useRef<McpUiState | null>(state);
  const pending = useRef(0);
  const last = useRef(Number.NEGATIVE_INFINITY);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!state) return;
    const n = newMessageCount(prev.current, state);
    prev.current = state;
    if (n <= 0) return;
    pending.current += n;
    const flush = () => {
      timer.current = null;
      const said = MCP_STR.newMessages(pending.current);
      setText((cur) => (cur === said ? `${said}${ZWSP}` : said));
      pending.current = 0;
      last.current = Date.now();
    };
    const wait = last.current + ANNOUNCE_EVERY_MS - Date.now();
    if (wait <= 0) flush();
    else if (!timer.current) timer.current = setTimeout(flush, wait);
  }, [state]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return text;
}

function ThreadRow({
  t,
  who,
  icon,
  state,
  id,
  active,
  onOpen,
  onHover,
  onMenu,
  nameOf,
}: {
  t: McpThreadSummary;
  who: string;
  icon: ResolvedSessionIcon;
  /** Absent once the other agent's session is gone. */
  state?: MarkState;
  id: string;
  active: boolean;
  nameOf: (handle: Handle) => string;
  onOpen(): void;
  onHover(): void;
  onMenu(e: React.MouseEvent): void;
}) {
  const at = Date.parse(t.lastAt);
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-label={[threadAccessibleName(t, nameOf), state && MARK_WORDS[state]]
        .filter(Boolean)
        .join(', ')}
      className={`mcpmsg-row${active ? ' mcpmsg-row--active' : ''}${
        t.unreadForYou ? ' mcpmsg-row--unread' : ''
      }`}
      onClick={onOpen}
      onMouseEnter={onHover}
      onContextMenu={onMenu}
    >
      {state ? (
        <LiveMark icon={icon} state={state} size={20} label="" />
      ) : (
        <ProgramMark icon={icon} size={20} />
      )}
      <span className="mcpmsg-row__main">
        <span className="mcpmsg-row__who">{who}</span>
        <span className="mcpmsg-row__title">{threadTitle(t)}</span>
      </span>
      <span className="mcpmsg-row__side">
        {t.unreadForYou && <span className="mcpmsg-row__dot" aria-hidden />}
        {t.topPriority === 'urgent' && (
          <span className="mcpmsg-chip mcpmsg-chip--urgent">
            <IconWarning size={11} />
            {MCP_STR.priority.urgent}
          </span>
        )}
        {t.paused && <span className="mcpmsg-chip">{MCP_STR.pausedShort}</span>}
        <time className="mcpmsg-row__time" dateTime={t.lastAt} title={STAMP.format(at)}>
          {relativeTime(at)}
        </time>
      </span>
    </div>
  );
}

/** Failure and loading both degrade to the plain first-run copy (install spec §2.6). */
function SetupEmptyState({ onOpenSettings }: { onOpenSettings(): void }) {
  const [setup, setSetup] = useState(false);
  useEffect(() => {
    let active = true;
    // The newest read wins: an install can land while the mount read is still in flight.
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      mcpInstallStatus(null).then(
        (status) => {
          if (active && mine === latest) setSetup(needsSetup(status));
        },
        (error: unknown) => {
          log.warn('mcp-install', 'status read failed', { error: String(error) });
          if (active && mine === latest) setSetup(false);
        },
      );
    };
    read();
    const off = onMcpInstallChanged(read);
    return () => {
      active = false;
      off();
    };
  }, []);
  if (!setup) return <EmptyState title={MCP_STR.firstRun} />;
  return (
    <EmptyState
      title={MCP_STR.install.setupTitle}
      hint={MCP_STR.install.setupBody}
      action={
        <button type="button" className="btn btn--sm" onClick={onOpenSettings}>
          {MCP_STR.install.setupButton}
        </button>
      }
    />
  );
}

/** A browser is no machine: until an agent is picked, no list is on its way to it. */
const nothingToLoad = ({ api, selectedAgentHandle, filterHandle }: MessagesPaneProps) =>
  isBrowserShell() && !api.state && !selectedAgentHandle && filterHandle === null;

/**
 * The Messages tab body (docs/specs/archive/2026-10-25-conduit-mcp-server.md §8–§10). The live region
 * sits outside the view switch: one region, mounted for the pane's life.
 */
export function MessagesPane(props: MessagesPaneProps) {
  const { state } = props.api;
  const resolvingAgent = props.filterHandle === undefined;
  const announcement = useNewMessageAnnouncer(state);
  const idle = nothingToLoad(props);
  return (
    <div className="mcpmsg">
      <MessagesView {...props} idle={idle} />
      {!resolvingAgent && !props.initialThreadId && Boolean(props.mailReceipts?.length) && (
        <ul className="mcpmsg-mail" aria-label="Message delivery">
          {props.mailReceipts?.map((row) => (
            <li key={row.id} title={row.agent}>
              <div>
                {row.state === 'waiting'
                  ? `Waiting for ${row.machine}`
                  : `Not sent to ${row.agent}`}
                {row.state === 'undelivered' && row.text && (
                  <details>
                    <summary>Message text</summary>
                    <p>{row.text}</p>
                  </details>
                )}
              </div>
              {row.state === 'undelivered' && (
                <button
                  type="button"
                  className="iconbtn"
                  aria-label={`Dismiss message to ${row.agent}`}
                  onClick={() => props.dismissMailReceipt?.(row.id)}
                >
                  <IconClose size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <span className="sr-only" aria-live="polite" role="status">
        {!resolvingAgent && announcement}
      </span>
    </div>
  );
}

function MessagesView({
  api,
  sessions,
  networkTargets,
  queuePersonMail,
  filterHandle,
  onFilterHandleChange,
  onOpenSettings,
  initialThreadId,
  initialRecipient,
  selection,
  spaceName,
  selectedAgentHandle,
  idle,
  offlineMachine,
}: MessagesPaneProps & { idle: boolean }) {
  const { state } = api;
  const display = useDisplayHandle();
  const [view, setView] = useState<View>(() =>
    initialThreadId
      ? { t: 'thread', threadId: initialThreadId }
      : initialRecipient
        ? { t: 'compose', replyTo: null, to: initialRecipient, back: { t: 'list' } }
        : { t: 'list' },
  );
  const [unreadOnly, setUnreadOnly] = useState(false);
  // By id, not index: a thread arriving above the active one must not move the selection.
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const scopeKey = selection.kind === 'space' ? `space:${selection.projectId}` : selection.kind;
  const [scope, setScope] = useState({ space: scopeKey, agent: filterHandle });
  const baseId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  useSlidingFill(listRef, '.mcpmsg-row--active');
  const newMessageRef = useRef<HTMLButtonElement>(null);
  // Where focus lands after the next view switch (spec §10); null leaves it alone.
  const focusNext = useRef<'list' | 'new-message' | null>(null);

  // Adjust the view before an old conversation can render under the new agent's scope.
  if (scope.space !== scopeKey || scope.agent !== filterHandle) {
    setScope({ space: scopeKey, agent: filterHandle });
    setActiveThreadId(null);
    setMenu(null);
    const threadId =
      view.t === 'thread' ? view.threadId : view.t === 'compose' ? view.replyTo?.threadId : null;
    const staysInScope =
      scope.space === scopeKey &&
      typeof filterHandle === 'string' &&
      threadId &&
      state?.threads.some((t) => t.threadId === threadId && t.participants.includes(filterHandle));
    if (view.t !== 'list' && filterHandle !== undefined && !staysInScope) setView({ t: 'list' });
  }

  const markStateOf = useMarkStateOf();

  useEffect(() => {
    if (initialThreadId) setView({ t: 'thread', threadId: initialThreadId });
  }, [initialThreadId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a view switch is the trigger.
  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === 'list') (listRef.current ?? newMessageRef.current)?.focus();
    else if (target === 'new-message') newMessageRef.current?.focus();
  }, [view]);

  // The same element as around the list, so that the list is uncovered from these shapes.
  const waiting = (
    <Loading ready={false} kind="rows" label="Loading messages">
      {null}
    </Loading>
  );
  if (filterHandle === undefined)
    return offlineMachine ? <EmptyState title={MCP_STR.offline(offlineMachine)} /> : waiting;
  const activeHandle = filterHandle === NO_AGENT ? null : filterHandle;

  const localTargets =
    state?.enabled && !state.loading && !state.storeError ? composeTargets(sessions, state) : [];
  const targets = [
    ...localTargets,
    ...(networkTargets ?? []).filter(
      (target) => !localTargets.some(({ handle }) => handle === target.handle),
    ),
  ];
  const newMessage = (targets.length > 0 || networkTargets === undefined) && (
    <button
      ref={newMessageRef}
      type="button"
      className="iconbtn"
      title={MCP_STR.newMessage}
      aria-label={MCP_STR.newMessage}
      onClick={() => setView({ t: 'compose', replyTo: null, back: { t: 'list' } })}
    >
      <IconPlus size={14} />
    </button>
  );

  if (view.t === 'compose') {
    const back = view.back;
    return (
      <MessageCompose
        key={view.replyTo?.threadId ?? 'new'}
        api={api}
        targets={targets}
        queuePersonMail={queuePersonMail}
        replyTo={view.replyTo}
        initialRecipient={view.to}
        draftAgent={activeHandle}
        onDone={() => {
          if (back.t === 'list') focusNext.current = 'new-message';
          setView(back);
        }}
      />
    );
  }

  if (networkTargets?.length && (!state || state.loading || !state.enabled || state.storeError))
    return <div className="mcpmsg__bar">{newMessage}</div>;
  if (idle) return null;

  if (!state || state.loading) return waiting;
  if (!state.enabled) {
    return (
      <EmptyState
        title={MCP_STR.off}
        action={
          <button type="button" className="btn btn--sm" onClick={onOpenSettings}>
            {MCP_STR.openSettings}
          </button>
        }
      />
    );
  }
  if (state.storeError) {
    return (
      <EmptyState
        role="alert"
        title={MCP_STR.loadError}
        hint={state.storeError}
        action={
          <button type="button" className="btn btn--sm" onClick={() => api.retry()}>
            {MCP_STR.retry}
          </button>
        }
      />
    );
  }

  const labels = new Map(targets.map((target) => [target.handle, target.label]));
  const nameOf = (handle: Handle) => labels.get(handle) ?? recipientName(handle, display);

  if (view.t === 'thread') {
    const summary = state.threads.find((t) => t.threadId === view.threadId);
    const toList = () => {
      setActiveThreadId(view.threadId);
      focusNext.current = 'list';
      setView({ t: 'list' });
    };
    return (
      <>
        <div className="mcpmsg__bar">
          <button
            type="button"
            className="iconbtn iconbtn--rot"
            title={MCP_STR.back}
            aria-label={MCP_STR.back}
            onClick={toList}
          >
            <IconChevron size={14} />
          </button>
          <span className="mcpmsg__bartitle">
            {summary ? threadTitle(summary) : MCP_STR.thread}
          </span>
        </div>
        <div className="mcpmsg__scroll">
          <MessageThread
            key={view.threadId}
            api={api}
            threadId={view.threadId}
            nameOf={nameOf}
            onReply={(replyTo) => setView({ t: 'compose', replyTo, back: view })}
          />
        </div>
      </>
    );
  }

  const scopedThreads = scopeMessageThreads({
    threads: state.threads,
    sessions,
    handlesBySession: Object.fromEntries(
      Object.entries(state.sessions).map(([sessionId, badge]) => [sessionId, badge.handle]),
    ),
    selection,
  });
  const threads =
    filterHandle === NO_AGENT
      ? []
      : visibleThreads(scopedThreads, { unreadOnly, handle: activeHandle });
  const activeIndex = Math.max(
    threads.findIndex((t) => t.threadId === activeThreadId),
    0,
  );
  const others = (t: McpThreadSummary) => {
    const agents = t.participants.filter((h) => h !== HUMAN_HANDLE);
    return agents.length ? agents : t.participants;
  };
  const sessionOf = (handle: Handle) =>
    sessions.find((s) => state.sessions[s.id]?.handle === handle);
  const stateOf = (handle: Handle) => {
    const session = sessionOf(handle);
    return session && markStateOf(session);
  };
  // No agent definitions here: the handle names the CLI, and a title-detected app covers the rest.
  const iconOf = (handle: Handle): ResolvedSessionIcon => {
    const session = sessionOf(handle);
    return session
      ? resolveAgentIcon({ session, agents: [], handle })
      : { type: 'kind', kind: agentIconKindFromText(handle) ?? 'agent' };
  };
  const openThread = (t: McpThreadSummary) => setView({ t: 'thread', threadId: t.threadId });
  const optionId = (i: number) => `${baseId}-opt-${i}`;

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (threads.length === 0) return;
    const go = (i: number) => {
      e.preventDefault();
      setActiveThreadId(threads[i].threadId);
      document.getElementById(optionId(i))?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'ArrowDown') go(Math.min(activeIndex + 1, threads.length - 1));
    else if (e.key === 'ArrowUp') go(Math.max(activeIndex - 1, 0));
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(threads.length - 1);
    else if (e.key === 'Enter') {
      e.preventDefault();
      openThread(threads[activeIndex]);
    }
  };

  const markThreadRead = async (threadId: string) => {
    const v = await api.getThread(threadId);
    if (!v) return;
    api.markRead(
      v.messages
        .filter((m) => {
          const st = m.recipients[HUMAN_HANDLE]?.status;
          return st !== undefined && st !== 'read' && st !== 'expired';
        })
        .map((m) => m.messageId),
    );
  };

  // Quiet only while it says nothing: a filter that is on, or an empty list, keeps it in view.
  const quiet = threads.length > 0 && !unreadOnly && !activeHandle;
  const toolbar = (
    <div className={`mcpmsg__bar${quiet ? ' mcpmsg__bar--quiet' : ''}`}>
      {newMessage}
      {state.threads.length > 0 && (
        <button
          type="button"
          className={`iconbtn mcpmsg__filter${unreadOnly ? ' mcpmsg__filter--on' : ''}`}
          title={MCP_STR.unreadOnly}
          aria-label={MCP_STR.unreadOnly}
          aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly((v) => !v)}
        >
          <Mail size={14} aria-hidden />
        </button>
      )}
      {selectedAgentHandle && (
        <button
          type="button"
          className={`iconbtn mcpmsg__filter${filterHandle === selectedAgentHandle ? ' mcpmsg__filter--on' : ''}`}
          title={MCP_STR.thisAgent}
          aria-label={MCP_STR.thisAgent}
          aria-pressed={filterHandle === selectedAgentHandle}
          onClick={() =>
            onFilterHandleChange(filterHandle === selectedAgentHandle ? null : selectedAgentHandle)
          }
        >
          <Bot size={14} aria-hidden />
        </button>
      )}
      {activeHandle && activeHandle !== selectedAgentHandle && (
        <span className="mcpmsg__scope">
          <span className="mcpmsg__scopetext">{nameOf(activeHandle)}</span>
          <button
            type="button"
            className="iconbtn"
            title={MCP_STR.clearFilter}
            aria-label={MCP_STR.clearFilter}
            onClick={() => {
              onFilterHandleChange(null);
            }}
          >
            <IconClose size={11} />
          </button>
        </span>
      )}
      {filterHandle !== NO_AGENT && !activeHandle && (
        <span className="mcpmsg__scopetext">
          {selection.kind === 'all'
            ? MCP_STR.scopeAll(scopedThreads.length)
            : selection.kind === 'none'
              ? MCP_STR.scopeNoSpace(scopedThreads.length)
              : MCP_STR.scopeSpace(spaceName ?? selection.projectId, scopedThreads.length)}
        </span>
      )}
    </div>
  );

  let body: React.ReactNode;
  if (state.threads.length === 0 && selection.kind !== 'all') {
    body = <EmptyState title={MCP_STR.noMessagesInScope} />;
  } else if (state.threads.length === 0) {
    body = <SetupEmptyState onOpenSettings={onOpenSettings} />;
  } else if (threads.length === 0) {
    body = (
      <EmptyState
        title={
          unreadOnly
            ? MCP_STR.noUnread
            : filterHandle
              ? MCP_STR.noMessagesForFilter
              : MCP_STR.noMessagesInScope
        }
        action={
          filterHandle || unreadOnly ? (
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => {
                setUnreadOnly(false);
                if (filterHandle) onFilterHandleChange(null);
              }}
            >
              {activeHandle ? MCP_STR.clearFilter : MCP_STR.showAll}
            </button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <div
        ref={listRef}
        className="mcpmsg__list"
        role="listbox"
        aria-label={MCP_STR.threadList}
        tabIndex={0}
        aria-activedescendant={optionId(activeIndex)}
        onKeyDown={onKeyDown}
      >
        {threads.map((t, i) => (
          <ThreadRow
            nameOf={nameOf}
            who={others(t).map(nameOf).join(', ')}
            icon={iconOf(others(t)[0])}
            state={stateOf(others(t)[0])}
            key={t.threadId}
            t={t}
            id={optionId(i)}
            active={i === activeIndex}
            onOpen={() => openThread(t)}
            onHover={() => setActiveThreadId(t.threadId)}
            onMenu={(e) => {
              e.preventDefault();
              setMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  {
                    label: MCP_STR.markRead,
                    disabled: !t.unreadForYou,
                    onClick: () => void markThreadRead(t.threadId),
                  },
                ],
              });
            }}
          />
        ))}
      </div>
    );
  }

  return (
    <Loading ready kind="rows" label="Loading messages">
      <div className="mcpmsg__scroll">{body}</div>
      {toolbar}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </Loading>
  );
}
