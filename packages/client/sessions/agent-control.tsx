import type { PersonEntry } from '@conduit/protocol/network/directory';
import { useEffect, useReducer, useRef, useState } from 'react';
import { PersonMark } from '../components/person-mark';
import { IconClose, IconKeyboard } from '../icons';
import type { ControlState } from '../terminal/terminal-control';
import './agent-control.css';

const CONTROL_STR = {
  take: 'Take control',
  cancel: 'Cancel the request',
  wants: (name: string) => `${name} wants control`,
  allow: 'Allow',
  keep: 'Keep',
  /** Only spoken: on screen the picture or the button says it. */
  yours: 'You are in control',
  theirs: (name: string) => `${name} is in control`,
  nobody: 'Nobody is in control',
  toType: 'Take control to type',
  stillTheirs: (name: string) => `${name} is still in control`,
};
const POINT_MS = 1500;

type Person = Pick<PersonEntry, 'id' | 'name'>;

/** Who types to this agent, in the agent bar. */
export function AgentControl({
  state,
  me,
  personOf,
  mayTake,
  onTake,
  onRelease,
  onAnswer,
  onKept,
}: {
  state: ControlState;
  me: string | null;
  personOf(id: string): Person;
  /** Someone who may only look sees who types, and no more. */
  mayTake: boolean;
  onTake(): void;
  onRelease(): void;
  onAnswer(person: string, allow: boolean): void;
  /** The request ended without control. */
  onKept(message: string): void;
}) {
  const { person, you, asked, waiting, missed, kept } = state;
  const holder = person === null || you ? null : personOf(person);
  const [said, setSaid] = useState('');
  /** The missed key that the button answers now. Each further one starts the time again. */
  const [pointed, setPointed] = useState<number | null>(null);
  const last = useRef({ person, you, missed, kept });
  const name = holder?.name ?? null;

  useEffect(() => {
    const before = last.current;
    last.current = { person, you, missed, kept };
    if (before.person !== person || before.you !== you)
      setSaid(you ? CONTROL_STR.yours : name ? CONTROL_STR.theirs(name) : CONTROL_STR.nobody);
    if (before.kept !== kept && name) onKept(CONTROL_STR.stillTheirs(name));
    if (before.missed === missed || !mayTake) return;
    setSaid(CONTROL_STR.toType);
    setPointed(missed);
  }, [person, you, missed, kept, name, mayTake, onKept]);
  useEffect(() => {
    if (pointed === null) return;
    const timer = setTimeout(() => setPointed(null), POINT_MS);
    return () => clearTimeout(timer);
  }, [pointed]);

  // Between somebody's own devices nothing is asked, so there is nothing to take back either.
  const asking = waiting !== null && holder !== null && holder.id !== me;
  return (
    <span className="agent-control">
      <span role="status" className="sr-only">
        {said}
      </span>
      {holder && <PersonMark person={holder} />}
      {mayTake && !you && (
        <button
          type="button"
          className="agent-control__take"
          aria-label={asking ? CONTROL_STR.cancel : CONTROL_STR.take}
          title={asking ? CONTROL_STR.cancel : CONTROL_STR.take}
          data-pointed={(pointed !== null && !asking) || undefined}
          onClick={asking ? onRelease : onTake}
        >
          {asking ? <IconClose size={14} /> : <IconKeyboard size={14} />}
        </button>
      )}
      {/* One at a time, in the bar's own row: the next one follows the answer. */}
      {asked.length > 0 && (
        <Question
          key={asked[0].person}
          name={personOf(asked[0].person).name}
          until={asked[0].until}
          onAnswer={(allow) => onAnswer(asked[0].person, allow)}
        />
      )}
    </span>
  );
}

function Question({
  name,
  until,
  onAnswer,
}: {
  name: string;
  until: number;
  onAnswer(allow: boolean): void;
}) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  return (
    <div className="agent-control__ask" role="group" aria-label={CONTROL_STR.wants(name)}>
      <span role="status" className="agent-control__question">
        {CONTROL_STR.wants(name)}
      </span>
      <span aria-hidden="true" className="agent-control__left">
        {left} s
      </span>
      <button type="button" className="btn btn--sm" onClick={() => onAnswer(false)}>
        {CONTROL_STR.keep}
      </button>
      <button type="button" className="btn btn--sm btn--primary" onClick={() => onAnswer(true)}>
        {CONTROL_STR.allow}
      </button>
    </div>
  );
}
