import { capStatusText } from '@conduit/workspace/agent-status-text';
import type { AttentionEntry } from '@conduit/workspace/attention';
import { Monitor } from 'lucide-react';
import type React from 'react';
import { useEffect, useState } from 'react';
import { AwayMenu } from '../attention/away-menu';
import { awayLabel } from '../attention/away-view-model';
import { IconBranch, IconDownload, IconWorktree } from '../icons';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { type DisplayHandle, useDisplayHandle } from '../messages/display-handle';
import { REQ_STR } from '../requests/request-strings';
import { CHROME_STR, clampPercent } from './chrome-strings';
import { useWorkbenchChromeState } from './workbench-chrome-state';

/** Seconds left until `until`, ticking once a second only while there is a deadline. */
function useSecondsLeft(until: string | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (until === null) return null;
  return Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));
}

/** The first entry's own reason, as the old header chip titled it; null when it has none. */
function attentionReason(entry: AttentionEntry | null, nameOf: DisplayHandle): string | null {
  if (entry?.kind === 'session') return entry.detail ?? null;
  if (!entry?.handle) return null;
  if (entry.kind === 'ask') return MCP_STR.ask.chipReason(nameOf(entry.handle));
  return entry.reason ? MCP_STR.attention[entry.reason](nameOf(entry.handle)) : null;
}

/**
 * The center column's footer (sidebar-agent-tree spec §7). Counts span the window, independent of
 * the sidebar's Space/search/folds; the need-you button routes to the first projected entry.
 */
export function StatusBar(): React.JSX.Element {
  const nameOf = useDisplayHandle();
  const { status, commandHint, focusAttention, update, presence, setAway } =
    useWorkbenchChromeState();
  const secondsLeft = useSecondsLeft(status.waitingUntil);
  const [awayOpen, setAwayOpen] = useState(false);
  const away = presence?.state === 'away';
  const awayText = away
    ? presence.until
      ? REQ_STR.awayUntil(awayLabel(presence.until))
      : CHROME_STR.away
    : CHROME_STR.away;
  const updateLabel =
    update.status?.status === 'downloading'
      ? CHROME_STR.update.statusDownloading(clampPercent(update.status.percent))
      : update.status?.status === 'ready'
        ? CHROME_STR.update.statusReady
        : null;
  const first = status.firstAttention;
  const needYou = CHROME_STR.needYou(status.attentionCount);
  const agentStatus = first?.agentStatus;
  const agentText = agentStatus && capStatusText(agentStatus.text, 300);
  const reason =
    agentStatus && agentText
      ? CHROME_STR.blockedStatus(agentStatus.name, agentText)
      : attentionReason(first, nameOf);
  return (
    <footer className="statusbar" data-status-bar aria-label={CHROME_STR.statusBar}>
      {status.machine !== null && (
        <span className="statusbar__item" data-status-item="machine">
          <Monitor size={13} aria-hidden />
          <span className="statusbar__text">{status.machine}</span>
        </span>
      )}
      {status.branch !== null && (
        <span className="statusbar__item" data-status-item="branch" title={status.branch}>
          <IconBranch size={13} />
          <bdi className="statusbar__text">{status.branch}</bdi>
        </span>
      )}
      {status.worktree !== null && (
        <span className="statusbar__item" data-status-item="worktree" title={status.worktree}>
          <IconWorktree size={13} />
          <span className="statusbar__text">
            {CHROME_STR.worktree} <bdi>{status.worktree}</bdi>
          </span>
        </span>
      )}
      <span className="statusbar__item" data-status-item="live">
        <span className="statusbar__dot" aria-hidden />
        {CHROME_STR.agents(status.liveCount)}
      </span>
      {first && needYou && (
        <button
          type="button"
          className="statusbar__item statusbar__attn"
          data-status-item="attention"
          title={reason ?? needYou}
          aria-label={agentText ? needYou : undefined}
          aria-description={agentText ? CHROME_STR.agentSays(agentText) : undefined}
          onClick={() => focusAttention(first)}
        >
          <span className="statusbar__dot statusbar__dot--attn" aria-hidden />
          {needYou}
          {secondsLeft !== null && ` · ${REQ_STR.waiting(secondsLeft)}`}
        </button>
      )}
      {presence && (
        <span className="statusbar__awaywrap">
          <button
            type="button"
            className={`statusbar__item statusbar__away${away ? ' statusbar__away--on' : ''}`}
            data-status-item="away"
            aria-haspopup="menu"
            aria-expanded={awayOpen}
            onClick={() => setAwayOpen((o) => !o)}
          >
            {awayText}
          </button>
          {awayOpen && (
            <AwayMenu
              presence={presence}
              now={Date.now()}
              onSetAway={setAway}
              onClose={() => setAwayOpen(false)}
            />
          )}
        </span>
      )}
      {updateLabel && (
        <button
          type="button"
          className="statusbar__item statusbar__update"
          data-status-item="update"
          title={updateLabel}
          aria-label={updateLabel}
          onClick={
            update.status?.status === 'ready' && update.status.releaseNotes?.trim()
              ? update.openNotes
              : update.reveal
          }
        >
          <IconDownload size={13} />
          <span className="statusbar__text">{updateLabel}</span>
        </button>
      )}
      {status.showCommandHint && commandHint !== '' && (
        <span className="statusbar__item statusbar__hint" data-status-item="commands">
          {CHROME_STR.commands(commandHint)}
        </span>
      )}
    </footer>
  );
}
