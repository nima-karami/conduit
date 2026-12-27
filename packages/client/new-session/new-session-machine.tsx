import { type Candidate, freestMachine } from '@conduit/protocol/network/freest-machine';
import type { MachineFacts } from '@conduit/protocol/network/machine-facts';
import { AGENT_CLIS } from '@conduit/workspace/conduit-mcp/install-types';
import type { AgentDefinition } from '@conduit/workspace/types';
import { useEffect, useEffectEvent, useState } from 'react';
import { SelectField, type SelectOption } from '../components/select-field';
import {
  type MachineAgent,
  type MachineChoice,
  programOf,
} from '../folder-browser/machine-choices';
import { IconBolt } from '../icons';
import { LoadBar } from '../machines/load-bar';
import { useMachineFacts } from '../machines/machine-facts';
import { MachineMark } from '../machines/machine-mark';
import { DIALOG_STR } from './new-session-strings';
import './new-session.css';

/** Here and not in the strings file, which is part of the web app's first load. */
const STR = {
  freest: 'Freest machine',
  noProgram: (program: string) => `No ${program}`,
};

const HERE = '';
/** Machine ids are uuids, so neither of these can be one. */
const FREEST = 'freest';
const FIRST_NUMBERS_MS = 2000;

export interface MachineRow extends Candidate {
  readonly form: 'full' | 'lite';
  /** The id its numbers are kept under; this computer has one once it has joined. */
  readonly factsId: string | null;
  /** Why it can't be picked. */
  readonly reason?: string;
  /** Freest may choose it. */
  readonly eligible: boolean;
}

export interface ThisComputer {
  readonly agents: readonly AgentDefinition[];
  /** What the directory says of it; empty before it has joined. */
  readonly reported: readonly MachineAgent[];
  readonly factsId: string | null;
}

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const ready = (agents: readonly MachineAgent[], program: string) =>
  agents.some((agent) => agent.state === 'ready' && (!program || programOf(agent.cli) === program));

const installedHere = (here: ThisComputer, program: string) =>
  here.agents.some((agent) => !program || programOf(agent.id) === program);

/** A local terminal is where one signs in, so only Freest passes over a program not signed in. */
const readyHere = (here: ThisComputer, program: string) =>
  installedHere(here, program) &&
  !here.reported.some((agent) => agent.state !== 'ready' && programOf(agent.cli) === program);

/** The ones that can be picked, least busy first and unknown last, then the others. */
export function machineRows({
  machines,
  here,
  program,
  programName,
  facts,
  running,
}: {
  machines: readonly MachineChoice[];
  here: ThisComputer | null;
  program: string;
  programName: string;
  facts: ReadonlyMap<string, MachineFacts>;
  running: ReadonlyMap<string, number>;
}): MachineRow[] {
  const numbers = (id: string | null) => ({
    factsId: id,
    load: facts.get(id ?? '')?.load ?? null,
    capacity: facts.get(id ?? '')?.capacity ?? null,
    running: running.get(id ?? '') ?? 0,
  });
  const noProgram = STR.noProgram(programName);
  const rows: MachineRow[] = machines.map((machine) => {
    const reason = machine.unavailable ?? (ready(machine.agents, program) ? undefined : noProgram);
    return {
      id: machine.id,
      name: machine.name,
      form: machine.form,
      ...numbers(machine.id),
      reason,
      eligible: reason === undefined,
    };
  });
  if (here) {
    rows.push({
      id: null,
      name: DIALOG_STR.thisComputer,
      form: 'full',
      ...numbers(here.factsId),
      reason: installedHere(here, program) ? undefined : noProgram,
      eligible: readyHere(here, program),
    });
  }
  const offline = new Set(machines.filter((one) => !one.online).map((one) => one.id));
  const busy = (row: MachineRow) => row.load?.processor ?? Number.POSITIVE_INFINITY;
  return rows.sort(
    (a, b) =>
      Number(a.reason !== undefined) - Number(b.reason !== undefined) ||
      (a.reason === undefined
        ? Number(busy(a) > busy(b)) - Number(busy(a) < busy(b))
        : Number(offline.has(a.id ?? '')) - Number(offline.has(b.id ?? ''))) ||
      names.compare(a.name, b.name),
  );
}

/** The known programs that some machine has ready, in the app's own order. */
export function readyPrograms(
  machines: readonly MachineChoice[],
  here: ThisComputer | null,
): string[] {
  return AGENT_CLIS.filter(
    (cli) =>
      machines.some((machine) => !machine.unavailable && ready(machine.agents, cli)) ||
      (here !== null && readyHere(here, cli)),
  );
}

/**
 * Picks when Freest is chosen, and again only when the program changes or the pick can no longer be
 * used: each machine has its own folders, so it can't move under the form.
 */
export function useFreestPick({
  freest,
  program,
  rows,
  starting,
  unconfirmed,
  onPick,
}: {
  freest: boolean;
  program: string;
  rows: readonly MachineRow[];
  starting: boolean;
  /** A start may have happened: asking again has to reach the same machine. */
  unconfirmed: boolean;
  onPick(machineId: string | null): void;
}) {
  const [picked, setPicked] = useState<{ program: string; id: string | null }>();
  const [waited, setWaited] = useState<string>();
  const eligible = rows.filter((row) => row.eligible);
  const lost = picked !== undefined && !eligible.some((row) => row.id === picked.id);
  const pending =
    freest &&
    !starting &&
    eligible.length > 0 &&
    (picked?.program !== program || (lost && !unconfirmed));
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setWaited(program), FIRST_NUMBERS_MS);
    return () => clearTimeout(timer);
  }, [pending, program]);
  // A computer that hasn't joined never has numbers, so it isn't waited for.
  const measured = eligible.every((row) => row.factsId === null || (row.load && row.capacity));
  const due = pending && (waited === program || measured);
  const pick = useEffectEvent(() => {
    const best = freestMachine(eligible);
    if (!best) return;
    setPicked({ program, id: best.id });
    setWaited(undefined);
    onPick(best.id);
  });
  useEffect(() => {
    if (due) pick();
  }, [due]);
  return {
    pending,
    name: picked && rows.find((row) => row.id === picked.id)?.name,
    reset() {
      setPicked(undefined);
      setWaited(undefined);
    },
  };
}

/** Rows keep the places they had in `order`; one that arrived since goes last. */
function inOrder(rows: readonly MachineRow[], order: readonly (string | null)[] | null) {
  if (!order) return rows;
  const place = (row: MachineRow) => {
    const at = order.indexOf(row.id);
    return at === -1 ? order.length : at;
  };
  return [...rows].sort((a, b) => place(a) - place(b));
}

/** Live while the menu is open. */
function RowLoad({ id }: { id: string | null }) {
  const load = useMachineFacts(false).get(id ?? '')?.load;
  return load ? <LoadBar percent={load.processor} value={`${load.processor}%`} /> : null;
}

export function NewSessionMachine({
  rows,
  selected,
  freest,
  pick,
  disabled,
  onChange,
  onFreest,
}: {
  rows: readonly MachineRow[];
  selected: string | null;
  freest: boolean;
  /** The name of the machine Freest stands for. */
  pick: string | undefined;
  disabled: boolean;
  onChange(machineId: string | null): void;
  onFreest(): void;
}) {
  /** A row must not move under the pointer when new numbers change which is least busy. */
  const [order, setOrder] = useState<readonly (string | null)[] | null>(null);
  // With this computer alone there is nothing to choose.
  if (selected === null && !rows.some((row) => row.id !== null)) return null;
  const gone = selected !== null && !rows.some((row) => row.id === selected);
  const sorted = [
    ...rows.filter((row) => row.reason === undefined),
    ...rows.filter((row) => row.reason !== undefined),
  ];
  const eligible = rows.filter((row) => row.eligible);
  const wouldBe = freestMachine(eligible)?.name;
  const option = (row: MachineRow, index: number): SelectOption => ({
    value: row.id ?? HERE,
    label: row.name,
    separatorBefore: index === 0,
    mark: <MachineMark machine={row.id} form={row.form} />,
    detail: row.reason ?? (
      <span className="ns-machine__load">
        <RowLoad id={row.factsId} />
      </span>
    ),
    disabled: row.reason !== undefined,
  });
  return (
    <section className="ns__section">
      <span className="ns__label">{DIALOG_STR.machine}</span>
      <SelectField
        ariaLabel={DIALOG_STR.machine}
        value={freest ? FREEST : (selected ?? HERE)}
        disabled={disabled}
        options={[
          {
            value: FREEST,
            label: STR.freest,
            note: (freest && pick) || undefined,
            detail: (freest && pick) || wouldBe,
            mark: <IconBolt size={16} />,
            disabled: eligible.length === 0,
          },
          ...(gone ? [{ value: selected, label: DIALOG_STR.machineGone, disabled: true }] : []),
          ...inOrder(sorted, order).map(option),
        ]}
        onOpenChange={(open) => setOrder(open ? sorted.map((row) => row.id) : null)}
        onChange={(value) => {
          if (value === FREEST) onFreest();
          else onChange(value === HERE ? null : value);
        }}
      />
    </section>
  );
}
