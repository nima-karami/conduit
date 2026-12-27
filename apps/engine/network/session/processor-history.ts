import { busyPercent, type Reading } from './machine-load';

const KEPT_MS = 5 * 60_000;
/** Longer than any interval between readings, so the machine slept or its clock was set. */
const GAP_MS = 3 * 60_000;

/** The processor readings of the last 5 minutes. */
export function createProcessorHistory() {
  let kept: (Reading & { at: number })[] = [];
  return {
    add(reading: Reading, at: number) {
      const last = kept.at(-1);
      const next = { ...reading, at };
      const passed = last ? at - last.at : 0;
      // The sums go down when a processor disappears, and nothing before that compares any more.
      const broken = last && (reading.total < last.total || reading.idle < last.idle);
      if (!last || broken || passed < 0 || passed > GAP_MS) kept = [next];
      else if (reading.total > last.total)
        kept = [...kept.filter((one) => at - one.at <= KEPT_MS), next];
    },
    /** Null before the first reading, and when the clock was set back since the last. */
    age(at: number): number | null {
      const last = kept.at(-1);
      return last && at >= last.at ? at - last.at : null;
    },
    /** Null until two readings can be compared. */
    busy(): { latest: number; recent: number } | null {
      const [before, last] = kept.slice(-2);
      if (!last) return null;
      const latest = busyPercent(before, last);
      // First to last rather than a mean of shares, so uneven intervals weigh by their length.
      const recent = busyPercent(kept[0], last);
      return latest === null || recent === null ? null : { latest, recent };
    },
  };
}
