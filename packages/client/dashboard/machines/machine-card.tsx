import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { WifiOff } from 'lucide-react';
import { useId, useRef } from 'react';
import { LiveMark } from '../../agent-marks/live-mark';
import { directoryMarkState } from '../../agent-marks/mark-state';
import { PersonMark } from '../../components/person-mark';
import { AskForAccessIn } from '../../sharing/ask-access';
import type { useAccessRequests } from '../../sharing/cloud-values';
import { DashPanel } from '../../shell/dashboard-panel';
import { useNetworkStore } from '../../shell/seams';
import type { AgentRow } from '../agents/agent-tree';
import { AGENTS_STR } from '../agents/agents-strings';
import { agentId, TravellingRow } from '../agents/travelling-row';
import { MachineIcon } from './machine-icon';
import { type MachineCard as Card, isOpen } from './machine-list';
import { MACHINES_STR } from './machines-strings';
import { knownPrograms } from './programs';
import { UpdateButton } from './update-button';

const AGENTS_SHOWN = 5;

export interface MachineCardActions {
  open(machine: string): void;
  openAgent(row: AgentRow): void;
  update(machine: string): void;
}

export function MachineCard({
  card: { machine, owner, mine, agents },
  update,
  notUpdated,
  requests,
  actions,
}: {
  card: Card;
  /** Null when there is nothing to install. */
  update: 'offered' | 'running' | null;
  /** Says what came of an update that didn't install. */
  notUpdated: string | null;
  requests: ReturnType<typeof useAccessRequests>;
  actions: MachineCardActions;
}) {
  const id = useId();
  const { thisMachine } = useNetworkStore();
  const nameButton = useRef<HTMLButtonElement>(null);
  const open = isOpen(machine) ? machine : null;
  const offline = open?.online === false;
  const bare =
    open !== null && knownPrograms(open.agents).every(({ state }) => state === 'not_installed');
  const more = agents.length - AGENTS_SHOWN;
  return (
    <DashPanel
      as="article"
      surface={`machine-${machine.id}`}
      className="machine-card"
      aria-labelledby={id}
      data-offline={offline || undefined}
    >
      <header className="machine-card__head">
        <MachineIcon machine={machine} />
        <h2 id={id}>
          <button
            ref={nameButton}
            type="button"
            className="machine-card__name"
            title={machine.name}
            onClick={() => actions.open(machine.id)}
          >
            {machine.name}
          </button>
        </h2>
        {update && !offline && (
          <UpdateButton
            state={update}
            onUpdate={() => actions.update(machine.id)}
            next={nameButton}
          />
        )}
        {offline && (
          <span
            className="machine-card__offline"
            role="img"
            title={MACHINES_STR.isOffline(machine.name)}
            aria-label={MACHINES_STR.isOffline(machine.name)}
          >
            <WifiOff size={14} aria-hidden />
          </span>
        )}
        {!open && (
          <AskForAccessIn
            on={{ kind: 'machine', id: machine.id }}
            label={MACHINES_STR.ask}
            requests={requests}
          />
        )}
        {!mine && owner && <PersonMark person={owner} />}
      </header>
      {notUpdated !== null && !offline && <p className="machine-card__bare">{notUpdated}</p>}
      {agents.length > 0 && (
        <ul>
          {agents.slice(0, AGENTS_SHOWN).map((row) => (
            <TravellingRow as="li" key={row.key} agent={agentId(row.session, thisMachine)}>
              <button
                type="button"
                className="machine-card__agent"
                aria-label={row.session.title}
                title={row.session.title}
                onClick={() => actions.openAgent(row)}
              >
                <LiveMark
                  icon={{
                    type: 'kind',
                    kind: agentIconKindFromText(row.session.harness) ?? 'terminal',
                  }}
                  state={directoryMarkState(row.session.state, offline)}
                  size={20}
                  label=""
                />
                <span>{row.session.title}</span>
              </button>
              {/* Said beside the button, whose name stays the agent's; offline is said by the card. */}
              {!offline && (
                <span
                  className="sr-only"
                  role="img"
                  aria-label={AGENTS_STR.states[row.session.state]}
                />
              )}
            </TravellingRow>
          ))}
          {more > 0 && (
            <li>
              <button
                type="button"
                className="machine-card__agent machine-card__more"
                onClick={() => actions.open(machine.id)}
              >
                {MACHINES_STR.more(more)}
              </button>
            </li>
          )}
        </ul>
      )}
      {bare && agents.length === 0 && (
        <p className="machine-card__bare">
          {MACHINES_STR.noPrograms}
          {mine && !offline && (
            <button type="button" className="btn btn--sm" onClick={() => actions.open(machine.id)}>
              {MACHINES_STR.install}
            </button>
          )}
        </p>
      )}
    </DashPanel>
  );
}
