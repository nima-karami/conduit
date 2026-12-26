import type { Grant, Level } from '@conduit/protocol/network/access';
import type { Directory } from '@conduit/protocol/network/directory';
import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { Eye, Keyboard, SquareTerminal } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { ProgramMark } from '../../agent-marks/live-mark';
import { PersonMark } from '../../components/person-mark';
import { IconCheck, IconPlus } from '../../icons';
import { Bones } from '../../motion/loading';
import { cliName } from '../../new-session/new-session-strings';
import type { CloudValue } from '../../sharing/cloud-values';
import { DashPanel } from '../../shell/dashboard-panel';
import { useDialogs } from '../../shell/seams';
import type { AgentActions } from '../agents/agent-actions';
import { AgentList } from '../agents/agent-list';
import type { AgentRow } from '../agents/agent-tree';
import { accessRows, type OpenMachine } from './machine-list';
import { MACHINES_STR } from './machines-strings';
import { knownPrograms } from './programs';
import { UpdateButton } from './update-button';

export type SetUp = (cli: string, step: 'install' | 'login') => Promise<void>;
const LEVEL_ICON: Record<Level, typeof Eye> = {
  view: Eye,
  control: Keyboard,
  'control-start': SquareTerminal,
};
const listed = new Intl.ListFormat(undefined, { type: 'unit', style: 'short' });

function Programs({ machine, setUp }: { machine: OpenMachine; setUp: SetUp | null }) {
  const id = useId();
  const [opening, setOpening] = useState<string | null>(null);
  const programs = knownPrograms(machine.agents);
  if (programs.length === 0) return null;
  const run = async (cli: string, step: 'install' | 'login') => {
    if (!setUp || opening !== null) return;
    setOpening(cli);
    await setUp(cli, step);
    setOpening(null);
  };
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="machine__title">
        {MACHINES_STR.agents}
      </h2>
      <ul className="machine__list">
        {programs.map(({ cli, state, version }) => {
          const missing = state === 'not_installed';
          return (
            <li key={cli} className="machine__program">
              <ProgramMark
                icon={{ type: 'kind', kind: agentIconKindFromText(cli) ?? 'terminal' }}
                size={22}
              />
              <span>{cliName(cli)}</span>
              {version && <span className="machine__dim">{version}</span>}
              <span className="machine__end">
                {state === 'ready' ? (
                  <span role="img" title={MACHINES_STR.ready} aria-label={MACHINES_STR.ready}>
                    <IconCheck size={14} />
                  </span>
                ) : setUp ? (
                  <button
                    type="button"
                    className="btn btn--sm"
                    aria-disabled={opening !== null || undefined}
                    onClick={() => void run(cli, missing ? 'install' : 'login')}
                  >
                    {opening === cli
                      ? MACHINES_STR.opening
                      : missing
                        ? MACHINES_STR.install
                        : MACHINES_STR.signIn}
                  </button>
                ) : (
                  <span className="machine__dim">
                    {missing ? MACHINES_STR.notInstalled : MACHINES_STR.notSignedIn}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Access({
  directory,
  machine,
  grants,
}: {
  directory: Directory;
  machine: OpenMachine;
  grants: CloudValue<readonly Grant[]>;
}) {
  const id = useId();
  const { share } = useDialogs();
  const mine = machine.owner === directory.me;
  const owner = directory.people.find(({ id }) => id === machine.owner);
  // Someone else's machine: only its owner knows everyone who can reach it.
  const rows = mine ? accessRows(directory, grants.value ?? [], machine.id) : [];
  const label = MACHINES_STR.share(machine.name);
  return (
    <section aria-labelledby={id}>
      <div className="agents-page__head">
        <h2 id={id}>{MACHINES_STR.access}</h2>
        {mine && (
          <button
            type="button"
            className="iconbtn"
            title={label}
            aria-label={label}
            onClick={() => share({ kind: 'machine', id: machine.id })}
          >
            <IconPlus size={16} />
          </button>
        )}
      </div>
      <ul className="machine__list machine__access">
        {owner && (
          <li>
            <PersonMark person={owner} decorative />
            <span>{mine ? MACHINES_STR.you : owner.name}</span>
          </li>
        )}
        {rows.map(({ person, level, to }) => {
          const Icon = LEVEL_ICON[level];
          const reach = listed.format(to);
          return (
            <li key={`${person.id} ${level}`}>
              <PersonMark person={person} decorative />
              <span>{person.name}</span>
              <span className="machine__end machine__dim">
                <span
                  role="img"
                  title={MACHINES_STR.levels[level]}
                  aria-label={MACHINES_STR.levels[level]}
                >
                  <Icon size={15} aria-hidden />
                </span>
                {reach && (
                  <span className="machine__reach" title={reach}>
                    {reach}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {mine && !grants.error && !grants.value && (
        <div
          className="machine__loading"
          role="img"
          aria-label={MACHINES_STR.accessLoading}
          title={MACHINES_STR.accessLoading}
        >
          <Bones rows={1} />
        </div>
      )}
      {mine && grants.error && !grants.value && (
        <p className="agents-page__problem" role="alert">
          {MACHINES_STR.accessFailed}
          <button type="button" className="btn btn--sm" onClick={grants.retry}>
            {MACHINES_STR.tryAgain}
          </button>
        </p>
      )}
    </section>
  );
}

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function MachinePage({
  directory,
  machine,
  running,
  actions,
  setUp,
  grants,
  notUpdated,
  update,
  onUpdate,
}: {
  directory: Directory;
  machine: OpenMachine;
  running: readonly AgentRow[];
  actions: AgentActions;
  /** Null when this person can't, or the machine is off. */
  setUp: SetUp | null;
  grants: CloudValue<readonly Grant[]>;
  /** Says what came of an update that didn't install. */
  notUpdated: string | null;
  /** Null when there is nothing to install. */
  update: 'offered' | 'running' | null;
  onUpdate(): void;
}) {
  const runningId = useId();
  const facts = useRef<HTMLDListElement>(null);
  return (
    <div className="machine-page">
      <DashPanel surface={`machine-${machine.id}`} className="machine__main">
        {running.length > 0 && (
          <section aria-labelledby={runningId}>
            <h2 id={runningId} className="machine__title">
              {MACHINES_STR.running}
            </h2>
            <AgentList label={MACHINES_STR.running} rows={running} actions={actions} oneMachine />
          </section>
        )}
        <Programs machine={machine} setUp={setUp} />
      </DashPanel>
      <DashPanel surface="col-1" className="machine__side agents-page__aside">
        <Access directory={directory} machine={machine} grants={grants} />
        <dl ref={facts} className="machine__facts" tabIndex={-1}>
          <dt>{MACHINES_STR.system}</dt>
          <dd>{MACHINES_STR.systems[machine.system]}</dd>
          <dt>{MACHINES_STR.version}</dt>
          <dd>
            {machine.form === 'lite' ? `${machine.version} ${MACHINES_STR.lite}` : machine.version}
          </dd>
          {(notUpdated !== null || (update === 'running' && machine.online)) && (
            <>
              <dt>{MACHINES_STR.update}</dt>
              <dd className="machine__not-updated">
                {notUpdated}
                {update && <UpdateButton state={update} onUpdate={onUpdate} next={facts} />}
              </dd>
            </>
          )}
          {!machine.online && (
            <>
              <dt>{MACHINES_STR.offlineSince}</dt>
              <dd>{when.format(machine.lastSeen)}</dd>
            </>
          )}
        </dl>
      </DashPanel>
    </div>
  );
}
