import { ChannelClosed } from '@conduit/protocol/network/channel';
import {
  FIND_LIMITS,
  type FindHit,
  type FindKind,
  type FindReply,
  type FindRequest,
} from '@conduit/workspace/contracts/find';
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
  /** Something was left unsearched or unsent, so there is more than is shown. */
  partial: boolean;
  /** Some place or terminal could not be searched. */
  skipped: boolean;
  /** A machine searched all it had and found nothing. */
  complete: boolean;
  invalid: boolean;
  /** Nothing to show yet, and long enough for that to be said. */
  waiting: boolean;
  /** Every machine asked has answered or failed. */
  settled: boolean;
  /** This question has something to say; until then `hits` are of the one before. */
  answered: boolean;
  /** The hits were found for other words than are asked now. */
  stale: boolean;
  /** The words the hits were found with. */
  words: FindWords;
  /** Machines that can not be reached. */
  offline: (string | null)[];
  /** Machines that were reached and could not search. */
  failed: (string | null)[];
  /** Machines that run a Conduit without `find`. */
  old: (string | null)[];
  /** Asks for the next part of what is still being searched. */
  more: () => void;
}

export interface FindWords {
  term: string;
  matchCase: boolean;
}

/** How long in all a search waits for one machine. The time a person reads is not counted. */
const MACHINE_MS = 10_000;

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
  /** The question and the words that `hits` answer. */
  from: string;
  words: FindWords;
  partial: boolean;
  skipped: boolean;
  complete: boolean;
  invalid: boolean;
  settled: boolean;
  offline: (string | null)[];
  failed: (string | null)[];
  old: (string | null)[];
}

const NOTHING: Answers = {
  key: '',
  scope: '',
  hits: [],
  from: '',
  words: { term: '', matchCase: false },
  partial: false,
  skipped: false,
  complete: false,
  invalid: false,
  settled: false,
  offline: [],
  failed: [],
  old: [],
};

/** A hit of another machine, with its ids and paths marked as that machine's. */
function marked(machine: string | null, hit: FindHit): FindHit {
  const session = qualify(machine, hit.session);
  return hit.kind === 'terminal'
    ? { ...hit, session }
    : { ...hit, session, root: qualify(machine, hit.root), path: qualify(machine, hit.path) };
}

const scoreOf = (hit: FindHit) => (hit.kind === 'files' ? hit.score : 0);

const UNREACHABLE = new Set<ChannelClosed['code']>([
  null,
  'machine_offline',
  'remote_off',
  'cloud_unreachable',
  'signed_out',
  'timeout',
]);

/** Which of the lines the bar says about a machine whose search failed. */
function failureOf(error: unknown): 'old' | 'offline' | 'failed' {
  if (!(error instanceof ChannelClosed)) return 'failed';
  if (error.code === 'machine_needs_update') return 'old';
  return UNREACHABLE.has(error.code) ? 'offline' : 'failed';
}

export function useFind(ask: FindAsk | null, find: FindCall): Found {
  const key = ask ? JSON.stringify(ask) : '';
  const scope = ask ? JSON.stringify([ask.kind, ask.targets]) : '';
  const [answers, setAnswers] = useState(NOTHING);
  /** The question whose rows before it have had their time. */
  const [late, setLate] = useState('');
  const call = useRef(find);
  call.current = find;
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
    interface Searching {
      busy: boolean;
      found: number;
      /** The file names kept of this machine, as they are in the answer. */
      names: FindHit[];
      skipped: boolean;
      /** What is left of its time, which runs only while something is asked of it. */
      left: number;
      since: number;
      time?: ReturnType<typeof setTimeout>;
    }
    const searching = new Map<FindTarget, Searching>();
    const next: Answers = {
      ...NOTHING,
      key,
      scope,
      from: key,
      words: { term: ask.term, matchCase: !!ask.matchCase },
      hits: [],
      offline: [],
      failed: [],
      old: [],
    };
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
        failed: [...next.failed],
        old: [...next.old],
      };
      // A broken expression finds nothing of its own, and what was there stays.
      setAnswers((was) =>
        answer.invalid && !answer.hits.length && was.scope === scope
          ? { ...answer, hits: was.hits, from: was.from, words: was.words }
          : answer,
      );
    };
    const stop = (target: FindTarget) => {
      call.current(target.machine, { do: 'stop', id }).catch((error: unknown) => {
        log.info('network', 'A search could not be stopped', {
          name: error instanceof Error ? error.name : typeof error,
        });
      });
    };
    const done = (target: FindTarget) => {
      clearTimeout(searching.get(target)?.time);
      searching.delete(target);
      left -= 1;
    };
    /** Ends a search that the machine has not ended itself. What is there stays. */
    const cut = (target: FindTarget) => {
      done(target);
      next.partial = true;
      stop(target);
    };
    const rest = (state: Searching) => {
      clearTimeout(state.time);
      state.busy = false;
      state.left -= performance.now() - state.since;
    };
    const send = (target: FindTarget, request: FindRequest) => {
      const state = searching.get(target);
      if (!state) return;
      state.busy = true;
      state.since = performance.now();
      state.time = setTimeout(() => {
        cut(target);
        show();
      }, state.left);
      call.current(target.machine, request).then(
        (reply) => {
          if (!current || searching.get(target) !== state) return;
          rest(state);
          // What a machine sends is bounded here too, as nothing makes it keep its own limit.
          // File names come folder by folder, so a better one can follow a full list: the best are kept.
          const byScore = query.kind === 'files';
          const room = byScore ? FIND_LIMITS.all : FIND_LIMITS.all - state.found;
          const hits = reply.hits.slice(0, room).map((hit) => marked(target.machine, hit));
          state.found += hits.length;
          state.skipped ||= reply.skipped > 0;
          next.skipped ||= reply.skipped > 0;
          next.hits.push(...hits);
          next.partial ||= reply.skipped > 0 || reply.hits.length > room;
          if (byScore) {
            state.names.push(...hits);
            if (state.names.length > FIND_LIMITS.all) {
              state.names.sort((a, b) => scoreOf(b) - scoreOf(a));
              const dropped = new Set(state.names.splice(FIND_LIMITS.all));
              next.hits = next.hits.filter((hit) => !dropped.has(hit));
              next.partial = true;
            }
          }
          if (reply.end) {
            done(target);
            next.partial ||= reply.end !== 'all' && reply.end !== 'invalid';
            next.invalid ||= reply.end === 'invalid';
            next.complete ||= reply.end === 'all' && !state.found && !state.skipped;
          } else if (!byScore && state.found === FIND_LIMITS.all) cut(target);
          show();
          // File names are ordered by score, so all of them are wanted. Of lines, only enough to
          // fill the list, and with none to show nobody will scroll for more.
          if (!reply.end && (query.kind === 'files' || !next.hits.length))
            send(target, { do: 'next', id });
        },
        (error: unknown) => {
          if (!current || searching.get(target) !== state) return;
          done(target);
          next[failureOf(error)].push(target.machine);
          log.info('network', 'A search of a machine failed', {
            name: error instanceof Error ? error.name : typeof error,
          });
          show();
        },
      );
    };
    const start = () => {
      for (const target of targets) {
        searching.set(target, {
          busy: false,
          found: 0,
          names: [],
          skipped: false,
          left: MACHINE_MS,
          since: 0,
        });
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
      for (const [target, state] of searching) {
        clearTimeout(state.time);
        stop(target);
      }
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
    skipped: answered && answers.skipped,
    complete: answered && answers.complete,
    answered,
    stale: shown.hits.length > 0 && shown.from !== key,
    words: shown.words,
    invalid: answered && answers.invalid,
    waiting: key !== '' && !answered && !stale,
    settled: answered && answers.settled,
    offline: answered ? answers.offline : [],
    failed: answered ? answers.failed : [],
    old: answered ? answers.old : [],
    more: askMore,
  };
}
