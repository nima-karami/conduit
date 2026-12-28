import type { FindHit, FindKind, FindReply, FindRequest } from '@conduit/workspace/contracts/find';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { useCallback, useEffect, useRef, useState } from 'react';
import { log } from '../log';

// What is found lives in this hook's state alone, and goes with the bar: terminal text can hold secrets.

export type FindCall = (machine: string | null, request: FindRequest) => Promise<FindReply>;

export interface FindTarget {
  /** Null is this computer. */
  machine: string | null;
  /** Only this agent, by the id its machine knows. */
  session?: string;
}

export interface FindAsk {
  kind: FindKind;
  term: string;
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  targets: readonly FindTarget[];
}

export interface Found {
  hits: FindHit[];
  /** The search stopped at its limit or its time, so there is more than is shown. */
  partial: boolean;
  invalid: boolean;
  /** Nothing to show yet, and long enough for that to be said. */
  waiting: boolean;
  /** Every machine asked has answered or failed. */
  settled: boolean;
  offline: (string | null)[];
  /** Machines that run a Conduit without `find`. */
  old: (string | null)[];
  /** Asks for the next part of what is still being searched. */
  more: () => void;
}

/** After the typing has stopped: a search of every machine waits longer than one of a single machine. */
const TYPING_MS = 120;
const TYPING_ALL_MS = 250;
/** How long the rows of the search before stay. */
const KEEP_MS = 150;

interface Answers {
  /** What was asked. */
  key: string;
  /** Which question it answers in kind and place, so that rows of another one are never shown for it. */
  scope: string;
  hits: FindHit[];
  partial: boolean;
  invalid: boolean;
  settled: boolean;
  offline: (string | null)[];
  old: (string | null)[];
}

const NOTHING: Answers = {
  key: '',
  scope: '',
  hits: [],
  partial: false,
  invalid: false,
  settled: false,
  offline: [],
  old: [],
};

/** A hit of another machine, with its ids and paths marked as that machine's. */
function marked(machine: string | null, hit: FindHit): FindHit {
  const session = qualify(machine, hit.session);
  return hit.kind === 'terminal'
    ? { ...hit, session }
    : { ...hit, session, root: qualify(machine, hit.root), path: qualify(machine, hit.path) };
}

export function useFind(
  ask: FindAsk | null,
  find: FindCall,
  /** Read when it matters: a machine says what it can do when it connects. */
  isOld: (machine: string | null) => boolean = () => false,
): Found {
  const key = ask ? JSON.stringify(ask) : '';
  const scope = ask ? JSON.stringify([ask.kind, ask.targets]) : '';
  const [answers, setAnswers] = useState(NOTHING);
  /** The question whose rows before it have had their time. */
  const [late, setLate] = useState('');
  const call = useRef({ find, isOld });
  call.current = { find, isOld };
  const more = useRef(() => {});

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `ask`, which is another object at every render
  useEffect(() => {
    more.current = () => {};
    if (!ask) {
      setAnswers(NOTHING);
      return;
    }
    const { targets, ...query } = ask;
    const id = crypto.randomUUID();
    let current = true;
    const searching = new Map<FindTarget, { busy: boolean }>();
    const next: Answers = { ...NOTHING, key, scope, hits: [], offline: [], old: [] };
    let left = targets.length;
    setLate('');
    setAnswers((was) => (was.key === key ? { ...was, key: '' } : was));
    /** Once there is anything to say: until then the rows before stay. */
    const show = () => {
      if (!next.hits.length && left > 0) return;
      const answer: Answers = {
        ...next,
        settled: left === 0,
        hits: [...next.hits],
        offline: [...next.offline],
        old: [...next.old],
      };
      // A broken expression finds nothing of its own, and what was there stays.
      setAnswers((was) =>
        answer.invalid && !answer.hits.length && was.scope === scope
          ? { ...answer, hits: was.hits }
          : answer,
      );
    };
    const send = (target: FindTarget, request: FindRequest) => {
      const state = searching.get(target);
      if (state) state.busy = true;
      call.current.find(target.machine, request).then(
        (reply) => {
          if (!current) return;
          if (state) state.busy = false;
          next.hits.push(...reply.hits.map((hit) => marked(target.machine, hit)));
          if (reply.end) {
            searching.delete(target);
            left -= 1;
            next.partial ||= reply.end === 'limit' || reply.end === 'time';
            next.invalid ||= reply.end === 'invalid';
          }
          show();
          // Nothing to fill the list with yet, so nobody will scroll for more.
          if (!reply.end && !next.hits.length) send(target, { do: 'next', id });
        },
        (error: unknown) => {
          if (!current) return;
          searching.delete(target);
          left -= 1;
          (call.current.isOld(target.machine) ? next.old : next.offline).push(target.machine);
          log.info('network', 'A search of a machine failed', {
            name: error instanceof Error ? error.name : typeof error,
          });
          show();
        },
      );
    };
    const start = () => {
      for (const target of targets) {
        if (call.current.isOld(target.machine)) {
          next.old.push(target.machine);
          left -= 1;
          continue;
        }
        searching.set(target, { busy: false });
        send(target, {
          do: 'start',
          id,
          query: { ...query, ...(target.session ? { session: target.session } : {}) },
        });
      }
      if (left === 0) show();
      more.current = () => {
        for (const [target, state] of searching) if (!state.busy) send(target, { do: 'next', id });
      };
    };
    const typing = setTimeout(start, targets.length > 1 ? TYPING_ALL_MS : TYPING_MS);
    const keep = setTimeout(() => setLate(key), KEEP_MS);
    return () => {
      current = false;
      clearTimeout(typing);
      clearTimeout(keep);
      for (const target of searching.keys())
        call.current.find(target.machine, { do: 'stop', id }).catch((error: unknown) => {
          log.info('network', 'A search could not be stopped', {
            name: error instanceof Error ? error.name : typeof error,
          });
        });
    };
  }, [key]);

  const askMore = useCallback(() => more.current(), []);
  const answered = answers.key === key && key !== '';
  // Until this question is answered, the rows of the one before it may stand in.
  const stale = !answered && key !== '' && late !== key && answers.scope === scope;
  const shown = answered || stale ? answers : NOTHING;
  return {
    hits: shown.hits,
    partial: answered && answers.partial,
    invalid: answered && answers.invalid,
    waiting: key !== '' && !answered && !stale,
    settled: answered && answers.settled,
    offline: answered ? answers.offline : [],
    old: answered ? answers.old : [],
    more: askMore,
  };
}
