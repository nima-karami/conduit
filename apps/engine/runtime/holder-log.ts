import * as os from 'node:os';
import type { HcMethods } from '@conduit/workspace/contracts/hc';

/** The end as hc records it. A stream's end has no times. */
export interface HcEnd {
  word?: string;
  startedMs?: number;
  endedMs?: number;
}

export interface HolderEnd {
  reason: string;
  sessions: number;
  endedAt?: string;
  /** The core ended too, so it knows only that its terminals were gone when it started again. */
  endedBefore?: string;
}
export interface HolderRecords {
  ended(end: HolderEnd): void;
  /** The computer started again since, which ends every terminal. */
  restarted(end: HolderEnd): void;
  core(ids: { corePid: number; holderPid?: number; holder?: string }): void;
}

const HOLDER_GONE: ReadonlySet<string> = new Set(['holder_lost', 'stopped_by_restart']);
/** The ends of one holder's terminals arrive one by one. */
const TOGETHER_MS = 1_000;

/** One record for what ended all terminals at once. */
export function createHolderLog(
  records: HolderRecords | undefined,
  bootedMs = () => Date.now() - os.uptime() * 1000,
) {
  let ends: HcEnd[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let known = '';
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const all = ends;
    ends = [];
    const booted = bootedMs();
    const before = (end: HcEnd) => end.startedMs !== undefined && end.startedMs < booted;
    for (const rebooted of [false, true])
      for (const reason of HOLDER_GONE) {
        const same = all.filter((end) => end.word === reason && before(end) === rebooted);
        if (!same.length) continue;
        const times = same.flatMap(({ endedMs }) => (endedMs === undefined ? [] : [endedMs]));
        const at = times.length ? new Date(Math.min(...times)).toISOString() : undefined;
        const end = {
          reason,
          sessions: same.length,
          ...(at && { [reason === 'holder_lost' ? 'endedAt' : 'endedBefore']: at }),
        };
        if (rebooted) records?.restarted(end);
        else records?.ended(end);
      }
  }
  return {
    ended(end: HcEnd) {
      if (!end.word || !HOLDER_GONE.has(end.word)) return;
      ends.push(end);
      timer ??= setTimeout(flush, TOGETHER_MS);
      timer.unref();
    },
    flush,
    core({ pid, holder }: HcMethods['server.status']['result']) {
      const ids = {
        corePid: pid,
        ...(holder ? { holderPid: holder.pid, holder: holder.instance } : {}),
      };
      const now = JSON.stringify(ids);
      if (now === known) return;
      known = now;
      records?.core(ids);
    },
  };
}
