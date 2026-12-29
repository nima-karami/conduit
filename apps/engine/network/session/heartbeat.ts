import { randomUUID } from 'node:crypto';
import type { AccessCheck } from '@conduit/protocol/network/access';
import { heartbeat } from '@conduit/protocol/network/cloud-api';
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import * as z from 'zod';

type Page = ReturnType<typeof heartbeat.parse>;
type Entry = Page['sessions'][number];
type DirectorySession = Omit<Entry, 'session' | 'title'> & {
  id: string;
  name: string;
  /** Who its owner agreed may see it through its space. */
  agreed?: readonly string[];
};
const sessionsMax = z.toJSONSchema(heartbeat.shape.sessions).maxItems;
const connectionsMax = z.toJSONSchema(heartbeat.shape.connections).maxItems;
const QUESTIONS_MAX = 1000;
function title(value: string) {
  const text = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  if (!text || /[\\/]/.test(text)) return 'Session';
  return Array.from(text)
    .slice(0, 64)
    .join('')
    .slice(0, 80)
    .replace(/[\ud800-\udbff]$/, '');
}

function agreedPeople(sessions: DirectorySession[]): NonNullable<Page['agreed']> {
  const groups = new Map<string, { people: string[]; sessions: string[] }>();
  for (const { id, space, agreed } of sessions) {
    if (space === null || !agreed?.length) continue;
    const people = agreed.toSorted();
    const group = groups.get(people.join()) ?? { people, sessions: [] };
    group.sessions.push(id);
    groups.set(people.join(), group);
  }
  return [...groups.values()];
}

export function heartbeatPages(
  machine: Page['machine'],
  sessions: DirectorySession[],
  connections: Page['connections'],
): Page[] {
  // The Cloud rejects the entire report if it contains more than 1,000 sessions.
  const selected = sessions
    .toSorted(
      (a, b) =>
        Number(a.state === 'ended') - Number(b.state === 'ended') ||
        b.lastActivity - a.lastActivity,
    )
    .slice(0, 1000);
  const report = randomUUID();
  const sessionLimit = sessionsMax;
  const connectionLimit = connectionsMax;
  if (!sessionLimit || !connectionLimit) throw new Error('Heartbeat must bound page sizes');
  const count = Math.max(
    1,
    Math.ceil(selected.length / sessionLimit),
    Math.ceil(connections.length / connectionLimit),
  );
  return Array.from({ length: count }, (_, index) => {
    const start = index * sessionLimit;
    const page = selected.slice(start, start + sessionLimit);
    // Explicit fields prevent a local session's prompt, path or runtime state from going to Cloud.
    return heartbeat.parse({
      machine,
      report,
      last: index === count - 1,
      agreed: agreedPeople(page),
      sessions: page.map(
        ({
          id,
          name,
          harness,
          state,
          space,
          controller,
          openedBy,
          lastActivity,
          turns,
          refused,
          asks,
        }) => ({
          session: id,
          title: title(name),
          harness,
          state,
          space,
          controller,
          openedBy,
          lastActivity,
          refused,
          turns,
          asks: asks && Math.min(asks, QUESTIONS_MAX),
        }),
      ),
      connections: connections.slice(index * connectionLimit, (index + 1) * connectionLimit),
    });
  });
}

// Leave room for two lost reports before presence lapses at 45 seconds.
const PERIOD = 15000;
const ANSWER_MS = 10_000;
/** The attempt whose pause is 8 seconds at most. */
const LONGEST_PAUSE = 3;
/** One that is refused is sent again every few seconds. */
const SAID_MS = 60_000;
export function createHeartbeat(
  cloud: CloudCaller,
  access: AccessCheck,
  read: () => Page[],
  arrived: (pages: Page[]) => void,
  refused: (reason: NetworkErrorCode | 'read_failed') => void,
) {
  const stop = new AbortController();
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let pending = false;
  let urgent = false;
  let said = Number.NEGATIVE_INFINITY;
  const accessWaiters = new Set<(fresh: boolean) => void>();
  /** Nothing else shows why the others see this machine as offline. */
  function tell(reason: NetworkErrorCode | 'read_failed') {
    if (reason === 'cloud_unreachable' || performance.now() - said < SAID_MS) return;
    said = performance.now();
    refused(reason);
  }
  function schedule(delay: number) {
    clearTimeout(timer);
    if (stop.signal.aborted) return;
    timer = setTimeout(() => void report(), delay);
    timer.unref();
  }
  /** Bounds the sign-in token as well, which the caller fetches without this signal. */
  async function send(body: Page) {
    const slow = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        slow.abort(new DOMException('No answer in time', 'TimeoutError'));
        reject(new Error('No answer to the report'));
      }, ANSWER_MS);
      timer.unref();
    });
    const signal = AbortSignal.any([stop.signal, slow.signal]);
    try {
      return await Promise.race([cloud.call('POST heartbeat', { body, signal }), late]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function report() {
    if (stop.signal.aborted) return;
    if (running) {
      pending = true;
      return;
    }
    clearTimeout(timer);
    running = true;
    pending = false;
    urgent = false;
    const checks = [...accessWaiters];
    accessWaiters.clear();
    let fresh = false;
    let pages: Page[] | undefined;
    try {
      pages = read();
      for (const body of pages) {
        const answer = await send(body);
        if (stop.signal.aborted) return;
        if (!answer.ok) tell(answer.error);
        if (!answer.ok || !(await access.apply(answer.value.snapshot)).ok)
          throw new Error('Directory update refused');
      }
      fresh = true;
      arrived(pages);
      attempts = 0;
      schedule(urgent ? 0 : pending ? 1000 : PERIOD);
    } catch {
      if (!stop.signal.aborted) {
        if (!pages) tell('read_failed');
        const delay = reconnectDelay(Math.min(attempts++, LONGEST_PAUSE));
        schedule(urgent ? 0 : delay);
      }
    } finally {
      running = false;
      for (const done of checks) done(fresh);
    }
  }
  function now() {
    if (running) urgent = true;
    else void report();
  }
  return {
    start: report,
    /** The answer to a report brings the new access, so nobody should wait for that. */
    accessChanged: now,
    confirmAccess(): Promise<boolean> {
      if (stop.signal.aborted) return Promise.resolve(false);
      return new Promise((done) => {
        accessWaiters.add(done);
        now();
      });
    },
    /** An agent stands still until somebody on any device hears of its question. */
    asksChanged: now,
    /** Until a report arrives the Cloud shows this machine as offline. */
    online() {
      attempts = 0;
      now();
    },
    changed() {
      if (running) pending = true;
      else if (!pending && !attempts) {
        pending = true;
        schedule(1000);
      }
    },
    close() {
      stop.abort();
      clearTimeout(timer);
      for (const done of accessWaiters) done(false);
      accessWaiters.clear();
    },
  };
}
