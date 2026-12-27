import type { RepoDTO } from '@conduit/workspace/protocol';
import type { AgentDefinition } from '@conduit/workspace/types';
import { type ReactNode, useRef } from 'react';
import { post } from '../bridge';
import { IconClock, IconTerminal } from '../icons';
import { useSurface } from '../motion/surfaces';
import { SIDEBAR_STR } from '../sessions/sidebar-strings';
import { useSettings } from '../settings/settings';
import { effectiveCombo, formatComboCompact, SHORTCUT_ACTIONS } from '../shortcuts';
import { formatAge, lastSessionTarget, plainShellTarget } from '../workbench/start-routes';

/**
 * Shared empty-state (M1) so every "nothing here yet" surface reads the same. `variant`
 * tunes spacing: `inline` for narrow side panels, `pane` for a full centered area,
 * `panel` for a rail that explains its own emptiness in place (§7.2).
 */
export function EmptyState({
  title,
  hint,
  icon,
  variant = 'inline',
  role,
  action,
}: {
  title: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  variant?: 'inline' | 'pane' | 'panel';
  /** e.g. 'alert' / 'status' when the empty state conveys a transient condition. */
  role?: string;
  /** Optional recovery affordance (e.g. a Retry button) rendered below the hint. */
  action?: ReactNode;
}) {
  return (
    <div className={`emptystate emptystate--${variant}`} role={role}>
      {icon && (
        <span className="emptystate__icon" aria-hidden>
          {icon}
        </span>
      )}
      <p className="emptystate__title">{title}</p>
      {hint && <p className="emptystate__hint">{hint}</p>}
      {action && <div className="emptystate__action">{action}</div>}
    </div>
  );
}

/**
 * The centre panel with no sessions: one way in, and the two shortcuts past it as icons. Each
 * tooltip carries what the icon and the label leave out.
 */
export function CenterEmptyState({
  repos,
  agents,
  onNewSession,
}: {
  repos: RepoDTO[];
  agents: AgentDefinition[];
  onNewSession?: () => void;
}) {
  const { settings } = useSettings();
  const card = useRef<HTMLDivElement>(null);
  useSurface(card, { id: 'main', layer: 'page' });
  const shell = plainShellTarget(repos, agents, settings.defaultAgentId);
  const last = lastSessionTarget(repos, agents, Date.now());

  const tip = (name: string, actionId: string, detail?: string): string => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === actionId);
    const combo = action && formatComboCompact(effectiveCombo(action, settings.shortcuts));
    return [detail ? `${name}: ${detail}` : name, combo && `(${combo})`].filter(Boolean).join(' ');
  };

  return (
    <div ref={card} className="center-empty center-empty--card">
      {onNewSession && (
        <button
          type="button"
          className="btn btn--primary"
          title={tip(SIDEBAR_STR.startAgent, 'newSession')}
          onClick={onNewSession}
        >
          {SIDEBAR_STR.startAgent}
        </button>
      )}
      {(shell || last) && (
        <div className="center-empty__more">
          {shell && (
            <button
              type="button"
              className="iconbtn"
              aria-label="Open a shell"
              title={tip('Open a shell', 'openShell')}
              onClick={() => post({ type: 'openRepo', path: shell.path, agentId: shell.agentId })}
            >
              <IconTerminal size={15} />
            </button>
          )}
          {last && (
            <button
              type="button"
              className="iconbtn"
              aria-label="Reopen last"
              title={tip(
                'Reopen last',
                'reopenLastSession',
                [last.repoName, last.agentLabel, formatAge(last.ageMs)].filter(Boolean).join(' · '),
              )}
              onClick={() => post({ type: 'openRepo', path: last.path, agentId: last.agentId })}
            >
              <IconClock size={15} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
