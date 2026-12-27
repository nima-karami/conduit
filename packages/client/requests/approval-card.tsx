import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { cliKindOfHandle } from '@conduit/workspace/conduit-mcp/handles';
import type { AskAnswer, AskSummary } from '@conduit/workspace/conduit-mcp/ui-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { LiveMark } from '../agent-marks/live-mark';
import { IconChevron, IconChevronDown } from '../icons';
import { Waiting } from '../loading/loading';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { type DisplayHandle, useDisplayHandle } from '../messages/display-handle';
import { useConduitMcp } from '../messages/use-conduit-mcp';
import { useSurface } from '../motion/surfaces';
import { PermissionsRequestBody } from '../permissions/permissions-request-body';
import { useOwnerPermissions } from '../permissions/use-owner-permissions';
import { requestTerminalFocus } from '../terminal/terminal-bus';
import { answerAsk, type PendingAskView, subscribeAskFocus, useAsks } from './mcp-ask-store';

export interface ApprovalCardProps {
  announce(text: string): void;
  /** The names people know this computer's agents by. */
  sessions?: readonly { id: string; name: string }[];
}

const STR = MCP_STR.ask;
const ELSEWHERE = ['deny', 'approve', 'always'] as const;
// After the shown ask changes without the user paging (answered, expired, cancelled), a press
// this soon was aimed at the ask that left: the second click of a double-click, a repeated
// Enter, or a click already on its way. Time, not a fresh-press rule, because a screen reader's
// browse mode activates with a bare click that no keydown or mousedown precedes.
const SWAP_GUARD_MS = 400;

export function summaryText(s: AskSummary): string {
  switch (s.tool) {
    case 'open_session':
      return STR.summary.open_session(s);
    case 'open_terminal':
      return STR.summary.open_terminal(s);
    case 'open_file':
      return STR.summary.open_file(s);
    case 'close_session':
      return STR.summary.close_session(s);
    case 'focus_session':
      return STR.summary.focus_session(s);
    case 'read_screen':
      return STR.summary.read_screen(s);
    case 'send_input':
      return STR.summary.send_input(s);
    case 'attach_folder':
      return STR.summary.attach_folder();
    case 'close_files':
      return STR.summary.close_files(s);
    case 'open_review':
      return STR.summary.open_review(s);
    case 'open_diff':
      return STR.summary.open_diff(s);
    case 'open_git_history':
      return STR.summary.open_git_history(s);
    case 'list_agents':
      return STR.summary.list_agents();
    case 'list_machines':
      return STR.summary.list_machines();
    case 'open_url':
      return STR.summary.open_url(s);
  }
}

function reasonText(a: PendingAskView): string {
  if (a.source === 'cli')
    return STR.reason.cli(MCP_STR.cliName[cliKindOfHandle(split(a.callerHandle).id)]);
  return STR.reason[a.source];
}

/** What the agent asks for. Another agent than itself is named. */
function wants(a: PendingAskView, nameOf: DisplayHandle): string {
  const s = a.summary;
  return s.tool === 'attach_folder' && s.target !== a.callerHandle
    ? `${summaryText(s)} to ${nameOf(s.target)}`
    : summaryText(s);
}

/**
 * The non-modal approval card (spec 2026-10-30-conduit-mcp-tool-policy §2.4, §9, §10). It never
 * takes focus on its own, so keys typed into a terminal can't answer it; the chip and the
 * session card's button move focus here on request.
 */
export function ApprovalCard({ announce, sessions }: ApprovalCardProps) {
  const asks = useAsks();
  const nameOf = useDisplayHandle();
  // An agent of another machine is already named with that machine.
  const agentName = useCallback(
    (a: PendingAskView) =>
      (split(a.askId).machine === null
        ? sessions?.find((s) => s.id === a.callerSessionId)?.name
        : undefined) ?? nameOf(a.callerHandle),
    [sessions, nameOf],
  );
  const api = useConduitMcp();
  const permissions = useOwnerPermissions(api, asks);
  // By id, not index: an arrival or another ask closing must never swap the ask under the
  // pointer. null, or an ask that has closed, shows the oldest.
  const [shownId, setShownId] = useState<string | null>(null);
  // Keyed by ask: paging to another request starts its arguments collapsed (spec §2.4).
  const [rawOpenFor, setRawOpenFor] = useState<string | null>(null);
  const rawId = useId();
  const regionRef = useRef<HTMLElement>(null);
  const returnTo = useRef<Element | null>(null);
  const announced = useRef(new Set<string>());
  const announceFrame = useRef<number | null>(null);
  const lastShown = useRef<string | null>(null);
  const pagedTo = useRef<string | null>(null);
  const guardUntil = useRef(0);
  const guardTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Shows the guard: a press it ignores reads as disabled rather than as a dead button.
  const [guarded, setGuarded] = useState(false);

  const shown = asks.find((a) => a.askId === shownId) ?? asks[0];
  const shownAskId = shown?.askId ?? null;
  useSurface(regionRef, {
    id: 'toast:approval',
    layer: 'toast',
    ...(shownAskId !== null && { shows: shownAskId }),
  });
  useLayoutEffect(() => {
    const prev = lastShown.current;
    lastShown.current = shownAskId;
    const paged = pagedTo.current === shownAskId;
    pagedTo.current = null;
    // The first ask to appear replaces nothing, so no press can have been aimed elsewhere.
    if (shownAskId === null || prev === null || prev === shownAskId || paged) return;
    guardUntil.current = Date.now() + SWAP_GUARD_MS;
    setGuarded(true);
    clearTimeout(guardTimer.current);
    guardTimer.current = setTimeout(() => setGuarded(false), SWAP_GUARD_MS);
  }, [shownAskId]);

  useEffect(() => () => clearTimeout(guardTimer.current), []);

  useEffect(() => {
    const fresh = asks.filter((a) => !announced.current.has(a.askId));
    const last = fresh.at(-1);
    if (!last) return;
    for (const a of fresh) announced.current.add(a.askId);
    const text = STR.announce(
      agentName(last),
      wants(last, nameOf),
      asks.indexOf(last) + 1,
      asks.length,
    );
    // A live region speaks only on a change: cleared now and written a frame later, a repeat
    // of the same text is still heard.
    announce('');
    if (announceFrame.current !== null) cancelAnimationFrame(announceFrame.current);
    announceFrame.current = requestAnimationFrame(() => {
      announceFrame.current = null;
      announce(text);
    });
  }, [asks, announce, agentName, nameOf]);

  useEffect(
    () => () => {
      if (announceFrame.current !== null) cancelAnimationFrame(announceFrame.current);
    },
    [],
  );

  useEffect(
    () =>
      subscribeAskFocus(() => {
        const region = regionRef.current;
        if (!region) return;
        if (!region.contains(document.activeElement)) returnTo.current = document.activeElement;
        region.focus();
      }),
    [],
  );

  if (typeof document === 'undefined' || !shown) return null;
  const ask = shown;
  const title = agentName(ask);
  const at = asks.indexOf(ask);
  const pageTo = (askId: string) => {
    pagedTo.current = askId;
    setShownId(askId);
  };
  const rawOpen = rawOpenFor === ask.askId;
  const permission = permissions.rows.find((r) => r.id === ask.askId);

  const giveBackFocus = () => {
    const back = returnTo.current;
    returnTo.current = null;
    if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
      back.focus();
      return;
    }
    // Nowhere recorded (tabbed in, or sent from nothing focused): the caller's terminal is where
    // the user works, and body would leave the keyboard nowhere.
    requestTerminalFocus(ask.callerSessionId);
    const left = document.activeElement;
    if (left instanceof HTMLElement && regionRef.current?.contains(left)) left.blur();
  };

  const focusAfterAnswer = (focusInside: boolean, wasLast: boolean) => {
    if (!focusInside) return;
    if (wasLast) giveBackFocus();
    else regionRef.current?.focus();
  };
  const answerElsewhere = (answer: AskAnswer) => {
    const focusInside = !!regionRef.current?.contains(document.activeElement);
    answerAsk(ask.askId, answer);
    focusAfterAnswer(focusInside, asks.length === 1);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    giveBackFocus();
  };

  // Rendered inside the floating stack (<Toasts>), which owns the portal and the anchor.
  return (
    <section
      ref={regionRef}
      className="askcard"
      role="region"
      aria-label={STR.region}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="askcard__head">
        <LiveMark
          icon={{ type: 'kind', kind: agentIconKindFromText(ask.callerHandle) ?? 'agent' }}
          state="needs_you"
          size={20}
          label=""
        />
        <div className="askcard__title" title={title}>
          {title}
        </div>
        {/* With one ask the pager keeps its slot, unseen, so the head's height never changes. */}
        <div className={asks.length > 1 ? 'askcard__pager' : 'askcard__pager askcard__pager--idle'}>
          <button
            type="button"
            className="iconbtn iconbtn--sm askcard__page"
            title={STR.prev}
            aria-label={STR.prev}
            disabled={at === 0}
            onClick={() => pageTo(asks[at - 1].askId)}
          >
            <IconChevron size={12} className="askcard__prevglyph" />
          </button>
          <span>{asks.length > 1 ? STR.pager(at + 1, asks.length) : ''}</span>
          <button
            type="button"
            className="iconbtn iconbtn--sm askcard__page"
            title={STR.next}
            aria-label={STR.next}
            disabled={at === asks.length - 1}
            onClick={() => pageTo(asks[at + 1].askId)}
          >
            <IconChevron size={12} />
          </button>
        </div>
      </div>
      <div className="askcard__summary">{wants(ask, nameOf)}</div>
      {ask.summary.tool === 'attach_folder' && (
        <code className="askcard__path">{ask.summary.path}</code>
      )}
      {ask.summary.tool === 'send_input' && (
        <div className="askcard__input">
          <pre className="askcard__inputtext">{STR.inputText(ask.summary)}</pre>
          {ask.summary.keys.length > 0 && (
            <div className="askcard__inputkeys">
              Keys: {STR.inputKeys(ask.summary)}
              {ask.summary.keys.includes('ctrl+c') && ` — ${STR.ctrlCWarning.toLowerCase()}`}
            </div>
          )}
        </div>
      )}
      <div className="askcard__raw">
        <button
          type="button"
          className="askcard__rawtoggle"
          aria-expanded={rawOpen}
          aria-controls={rawId}
          onClick={() => setRawOpenFor(rawOpen ? null : ask.askId)}
        >
          <IconChevronDown size={12} className="askcard__rawchev" />
          {STR.rawArgs}
        </button>
        <div id={rawId} hidden={!rawOpen}>
          {rawOpen && (
            <>
              <div className="askcard__reason">{reasonText(ask)}</div>
              <code className="askcard__tool">{ask.tool}</code>
              <pre className="askcard__args">{JSON.stringify(ask.args, null, 2)}</pre>
            </>
          )}
        </div>
      </div>
      {split(ask.askId).machine !== null ? (
        // The list of permissions holds only this computer's own.
        <div className="askcard__actions" role="group" aria-label={STR.answers}>
          {ELSEWHERE.filter((answer) => ask.grantable || answer !== 'always').map((answer) => (
            <button
              key={answer}
              type="button"
              className={answer === 'approve' ? 'btn btn--sm btn--primary' : 'btn btn--sm'}
              disabled={guarded || ask.stale}
              onClick={() => answerElsewhere(answer)}
            >
              {STR[answer]}
            </button>
          ))}
        </div>
      ) : permission ? (
        <PermissionsRequestBody
          key={ask.askId}
          guarded={guarded}
          request={permission}
          answer={async (id, answer) => {
            if (Date.now() < guardUntil.current)
              return {
                ok: false,
                reason: 'not_answerable',
                message: 'Wait for the current request.',
              };
            const focusInside = !!regionRef.current?.contains(document.activeElement);
            const wasLast = asks.length === 1;
            const result = await api.answerPermission(id, answer);
            if (result.ok) focusAfterAnswer(focusInside, wasLast);
            return result;
          }}
        />
      ) : permissions.error ? (
        <div role="alert">
          Could not load permission options.{' '}
          <button type="button" className="btn btn--sm" onClick={permissions.retry}>
            Retry
          </button>
        </div>
      ) : (
        <Waiting kind="rows" label="Loading permission options…" room={108} />
      )}
    </section>
  );
}
