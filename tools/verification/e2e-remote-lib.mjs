/**
 * Pure pieces of `npm run e2e:remote` (tools/verification/e2e-remote.mjs): argument parsing, run correlation,
 * in-flight matching, state mapping and printing. Spec: docs/specs/archive/2026-09-29-remote-e2e-lean-loop.md §A, §3.
 */
import { createHash } from 'node:crypto';
import { repeatRates } from '../../test/e2e/ci/ci-merge-results.mjs';

export const USAGE =
  'usage: npm run e2e:remote -- [--affected (default) | --release | --full | --rerun <runId> | <name>…] [--repeat N] [--shards N] [--no-wait] [--verify | --no-verify] [--out <dir>] [--timeout <min>]';

const IN_FLIGHT = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);

export function parseArgs(argv) {
  const o = {
    full: false,
    affected: false,
    names: [],
    shards: 0,
    wait: true,
    verify: undefined,
    out: null,
    timeoutMin: 60,
    repeat: 1,
    rerun: null,
    release: false,
  };
  const num = (flag, v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? n : { error: `${flag} needs a non-negative integer` };
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--full') o.full = true;
    else if (a === '--affected') o.affected = true;
    else if (a === '--release') o.release = true;
    else if (a === '--rerun') {
      const id = argv[++i];
      if (!/^[1-9]\d*$/.test(id ?? '')) return { error: '--rerun needs a run id' };
      o.rerun = Number(id);
    } else if (a === '--no-wait') o.wait = false;
    else if (a === '--verify') o.verify = true;
    else if (a === '--no-verify') o.verify = false;
    else if (a === '--repeat') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 2 || n > 50) {
        return { error: '--repeat needs an integer 2–50' };
      }
      o.repeat = n;
    } else if (a === '--shards' || a === '--timeout') {
      const n = num(a, argv[++i]);
      if (typeof n === 'object') return n;
      if (a === '--shards') o.shards = n;
      else o.timeoutMin = n;
    } else if (a === '--out') {
      o.out = argv[++i];
      if (!o.out) return { error: '--out needs a directory' };
    } else if (a.startsWith('--')) return { error: `unknown flag ${a}` };
    else o.names.push(a);
  }
  const modes = [o.full, o.affected, o.release, o.rerun !== null, o.names.length > 0];
  if (modes.filter(Boolean).length > 1) {
    return { error: 'pass one of --affected, --release, --full, --rerun or names' };
  }
  if (o.repeat > 1 && !o.names.length) {
    return { error: '--repeat only works with named scenarios' };
  }
  if (o.release) o.affected = true;
  else if (!o.full && o.rerun === null && !o.names.length) o.affected = true;
  o.names = [...new Set(o.names)].sort();
  o.verify ??= o.full || o.affected;
  return o;
}

/** Rows that finished clean: nothing to rerun (a quarantined failure is clean by declaration). */
const CLEAN = new Set(['PASS', 'SKIP', 'EXCLUDED', 'QUARANTINED-FAIL']);

/**
 * The scenarios `--rerun` runs again, or `{ error }` when the run left no usable result. An affected
 * run's set is what it should have proven, so a scenario it selected but never reported is rerun
 * too; any other run is judged by its rows.
 * @returns {{ names: string[] } | { error: string }}
 */
export function rerunNames(result) {
  const rows = Array.isArray(result?.results) ? result.results : null;
  const planned = Array.isArray(result?.affected?.names) ? result.affected.names : null;
  if (!rows || result.prepare === 'failure' || (!rows.length && !planned)) {
    return {
      error: 'the run has no usable result (its prepare or plan failed): run it again whole',
    };
  }
  const clean = new Set(
    rows
      .filter((r) => CLEAN.has(r?.status) && (r.attempts ?? 1) <= 1 && r.attempt == null)
      .map((r) => r.name),
  );
  const wanted = planned ?? rows.map((r) => r?.name);
  return { names: [...new Set(wanted.filter((n) => n && !clean.has(n)))].sort() };
}

/** Why `--rerun` must refuse, or null: the run's tree must be the tree HEAD has. */
export function rerunRefusal({ runTree, headTree, runId }) {
  if (!runTree) return `run ${runId}: could not resolve the tree it tested`;
  if (runTree !== headTree) {
    return `run ${runId} tested tree ${runTree.slice(0, 7)}, but HEAD's tree is ${headTree.slice(0, 7)}; check out that tree to rerun it`;
  }
  return null;
}

/** `base` is the diff base of an `--affected` selection: the same HEAD and base select the same. */
export function selectionKey({ full, affected, names, verify, base, repeat, rerun }) {
  let key;
  if (full) key = 'full';
  else if (rerun) key = `r-${rerun}`;
  else if (affected) key = `a-${base.slice(0, 7)}`;
  else key = `n-${createHash('sha256').update(names.join(' ')).digest('hex').slice(0, 8)}`;
  if ((repeat ?? 1) > 1) key = `${key}-r${repeat}`;
  return verify ? key : `${key}-nv`;
}

export function makeNonce(selKey, rand, lane) {
  return `${selKey}.${lane}.${rand}`;
}

/** Inverse of e2e.yml's `run-name: e2e <selection> <nonce>`. */
export function parseTitle(title) {
  const m = /^e2e (\S+) (\S+)$/.exec(title ?? '');
  if (!m) return null;
  const [selKey, lane, rand] = m[2].split('.');
  const validLane = rand && /^[a-f0-9]{32}$/.test(lane) ? lane : null;
  return { selection: m[1], nonce: m[2], selKey: lane ? selKey : null, lane: validLane };
}

function toolRunTitle(run) {
  const title = parseTitle(run.displayTitle);
  if (!title?.selKey || run.event !== 'workflow_dispatch') return null;
  const rand = title.nonce.split('.').at(-1);
  return /^[a-f0-9]{8}$/.test(rand) &&
    run.headBranch === `ci/e2e/${run.headSha.slice(0, 7)}-${rand}`
    ? title
    : null;
}

export function supersededRuns(runs, { lane, newer }) {
  const next = toolRunTitle(newer);
  if (next?.lane !== lane) return [];
  return runs.filter((run) => {
    if (
      !IN_FLIGHT.has(run.status) ||
      run.databaseId >= newer.databaseId ||
      run.headSha === newer.headSha
    )
      return false;
    const old = toolRunTitle(run);
    return (
      old?.lane === lane &&
      (old.selKey === next.selKey || (next.selection === 'full' && old.selection !== 'full'))
    );
  });
}

export function matchInFlight(runs, { sha, selKey, full, lane }) {
  const live = runs.filter((r) => IN_FLIGHT.has(r.status));
  const same = live.find((r) => r.headSha === sha && toolRunTitle(r)?.selKey === selKey);
  if (same) return { attach: same };
  if (full) {
    const other = live.find(
      (r) =>
        parseTitle(r.displayTitle)?.selection === 'full' &&
        (toolRunTitle(r)?.lane !== lane || toolRunTitle(r)?.selKey !== selKey),
    );
    if (other) return { waitFor: other };
  }
  return { dispatch: true };
}

/** A `gh run view --json status,conclusion,jobs` payload → the spec's run state. */
export function runState(view) {
  if (view.status === 'completed') return 'completed';
  const jobs = view.jobs ?? [];
  const done = (j) => j.status === 'completed';
  // A run goes back to 'queued' while its later jobs wait for a runner; its jobs still say where it is.
  if (view.status !== 'in_progress' && !jobs.some(done)) return 'queued';
  const prepare = jobs.find((j) => j.name === 'prepare');
  if (!prepare || !done(prepare)) return 'preparing';
  const shards = jobs.filter((j) => /^shard \d+$/.test(j.name));
  const finished = shards.filter(done).length;
  if (finished < shards.length || shards.length === 0)
    return `running ${finished}/${shards.length}`;
  return 'reporting';
}

export function finalStatus(conclusion, result) {
  if (conclusion === 'cancelled') return 'cancelled';
  return result?.status ?? 'infra-error';
}

export function exitCodeFor(status) {
  if (status === 'passed') return 0;
  if (status === 'failed' || status === 'flaky') return 1;
  return 2;
}

const localCommand = (name) => `npm run e2e -- ${name}`;

/**
 * Named scenarios that `exclusions` (test/e2e/remote-exclusions.json) keeps off the runner: all of
 * them → refuse; some → a notice. Either way each name comes with its local command.
 * @returns {{ refuse?: string, notice?: string }}
 */
export function checkExclusions(names, exclusions) {
  const excluded = names.filter((n) => Object.hasOwn(exclusions, n));
  if (!excluded.length) return {};
  const list = excluded
    .map((n) => `  ${n}: ${exclusions[n]}\n    run locally: ${localCommand(n)}`)
    .join('\n');
  if (excluded.length === names.length) {
    return { refuse: `every named scenario is excluded from the runner:\n${list}` };
  }
  return { notice: `excluded from the runner (reported EXCLUDED, not run):\n${list}` };
}

const ICON = { PASS: '✓', FLAKY: '~', SKIP: '○', EXCLUDED: '-', 'QUARANTINED-FAIL': 'q' };

export function formatResults(result) {
  const lines = [];
  const rates = repeatRates(result.results);
  if (rates.length) {
    for (const g of rates) {
      lines.push(`  ${g.name}  ${g.passed}/${g.total}`);
      for (const f of g.failures) lines.push(`    ${f}`);
    }
  } else {
    for (const r of result.results) {
      const where = r.shard ? ` [s${r.shard}]` : '';
      let why = r.reason ? ` — ${r.reason}` : '';
      if (r.status === 'EXCLUDED') why += `; run locally: ${localCommand(r.name)}`;
      if (r.alsoFailingOnNightly) {
        why += ` (also failing on the last nightly, ${result.lastNightlySha?.slice(0, 7)})`;
      }
      lines.push(
        `  ${r.name} ... ${ICON[r.status] ?? '✗'} ${r.status} (${r.seconds}s)${where}${why}`,
      );
    }
  }
  const c = {};
  for (const r of result.results) c[r.status] = (c[r.status] ?? 0) + 1;
  lines.push('', '── Summary ──────────────────────────────────────');
  lines.push(
    `  ${result.status}: ${Object.entries(c)
      .map(([s, n]) => `${n} ${s}`)
      .join('  ')}`,
  );
  if (result.verify) lines.push(`  verify job: ${result.verify}`);
  const links = [...new Set(result.results.map((r) => r.artifact).filter(Boolean))];
  for (const l of links) lines.push(`  artifacts: ${l}`);
  if (result.rerun) lines.push(`  re-run the INFRA scenarios: ${result.rerun}`);
  for (const c of result.quarantineCandidates ?? []) {
    lines.push(
      `  quarantine candidate: ${c.name} (FLAKY ${c.count} in 14 days); quarantine via test/e2e/quarantine.json`,
    );
  }
  for (const w of result.warnings ?? []) lines.push(`  warning: ${w}`);
  if (result.url) lines.push(`  run: ${result.url}`);
  return lines.join('\n');
}

/**
 * Whether a failed `gh` call is worth repeating: a GitHub 5xx, 429 / secondary rate limit, or a
 * network-level failure. Any other HTTP status (auth, not found, validation) is final.
 */
export function isTransientGhError(message) {
  const m = String(message ?? '');
  const http = /HTTP (\d{3})/.exec(m);
  if (http) return http[1] === '429' || http[1].startsWith('5');
  return /secondary rate limit|ECONNRESET|ETIMEDOUT|connection reset|timeout|TLS/i.test(m);
}

/**
 * Run `fn` (sync or async) until it succeeds, a non-transient error, or `attempts` runs out; the
 * delay doubles from `baseMs` and is capped at `maxMs`.
 */
export async function withGhRetry(
  fn,
  { attempts = 5, baseMs = 2000, maxMs = 30_000, sleep, onRetry = () => {} } = {},
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= attempts || !isTransientGhError(e?.message ?? e)) throw e;
      const delayMs = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
      onRetry(e, attempt, delayMs);
      await sleep(delayMs);
    }
  }
}
