import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkExclusions,
  exitCodeFor,
  finalStatus,
  formatResults,
  isTransientGhError,
  makeNonce,
  matchInFlight,
  parseArgs,
  parseTitle,
  rerunNames,
  rerunRefusal,
  runState,
  selectionKey,
  supersededRuns,
  withGhRetry,
} from '../../tools/verification/e2e-remote-lib.mjs';

const lane = 'a'.repeat(32);
const namesTitle = `e2e names n-12345678.${lane}.deadbeef`;
const run = (
  over: Partial<{
    databaseId: number;
    displayTitle: string;
    status: string;
    headSha: string;
    headBranch: string;
    event: string;
  }>,
) => ({
  databaseId: 1,
  url: 'https://x/runs/1',
  displayTitle: 'e2e full full.deadbeef',
  status: 'in_progress',
  headSha: 'sha1',
  headBranch: 'ci/e2e/sha1-deadbeef',
  event: 'workflow_dispatch',
  ...over,
});

describe('parseArgs', () => {
  it('parses --full and names', () => {
    expect(parseArgs(['--full', '--no-wait'])).toMatchObject({
      full: true,
      wait: false,
    });
    expect(parseArgs(['b', 'a', 'a', '--shards', '4'])).toMatchObject({
      names: ['a', 'b'],
      shards: 4,
    });
  });

  it('a full run asks for end-to-end tests only', () => {
    expect(parseArgs(['--full'])).toMatchObject({ verify: false });
    expect(parseArgs(['--full', '--verify'])).toMatchObject({ verify: true });
  });

  it('--affected is the default selection', () => {
    expect(parseArgs([])).toMatchObject({ affected: true, full: false, names: [] });
    expect(parseArgs(['--affected'])).toMatchObject({ affected: true, verify: false });
    expect(parseArgs(['--full'])).toMatchObject({ affected: false });
    expect(parseArgs(['cwd'])).toMatchObject({ affected: false, verify: false });
    expect(parseArgs(['cwd', '--verify'])).toMatchObject({ verify: true });
  });

  it('takes one kind of selection', () => {
    expect(parseArgs(['--full', 'cwd'])).toHaveProperty('error');
    expect(parseArgs(['--affected', 'cwd'])).toHaveProperty('error');
    expect(parseArgs(['--affected', '--full'])).toHaveProperty('error');
    expect(parseArgs(['--shards', 'x', 'cwd'])).toHaveProperty('error');
  });

  it('parses --repeat N only with named scenarios, 2–50', () => {
    expect(parseArgs(['--repeat', '20', 'go-lsp'])).toMatchObject({
      names: ['go-lsp'],
      repeat: 20,
      full: false,
      affected: false,
    });
    expect(parseArgs(['--repeat', '20', '--full'])).toHaveProperty('error');
    expect(parseArgs(['--repeat', '1'])).toHaveProperty('error');
    expect(parseArgs(['--repeat', '51'])).toHaveProperty('error');
  });
});

describe('--rerun and --release', () => {
  it('--rerun takes a run id and nothing else as its selection', () => {
    expect(parseArgs(['--rerun', '50169735293'])).toMatchObject({
      rerun: 50169735293,
      affected: false,
      full: false,
      names: [],
      verify: false,
    });
    for (const argv of [
      ['--rerun'],
      ['--rerun', 'abc'],
      ['--rerun', '0'],
      ['--rerun', '1', 'cwd'],
      ['--rerun', '1', '--full'],
      ['--rerun', '1', '--affected'],
      ['--rerun', '1', '--release'],
      ['--rerun', '1', '--repeat', '3'],
    ]) {
      expect(parseArgs(argv)).toHaveProperty('error');
    }
  });

  it('--release is an affected selection', () => {
    expect(parseArgs(['--release'])).toMatchObject({
      release: true,
      affected: true,
      verify: false,
    });
    expect(parseArgs(['--release', '--full'])).toHaveProperty('error');
    expect(parseArgs(['--release', 'cwd'])).toHaveProperty('error');
  });

  it('a rerun has its own selection key per run it repeats', () => {
    const o = { full: false, names: ['a'], rerun: 7, verify: false };
    expect(selectionKey(o)).toBe('r-7-nv');
    expect(selectionKey({ ...o, rerun: 8 })).not.toBe(selectionKey(o));
  });

  it('reruns every scenario that did not finish clean', () => {
    const result = {
      results: [
        { name: 'theme-first-paint', status: 'FLAKY', attempts: 2 },
        { name: 'cwd', status: 'PASS', attempts: 1 },
        { name: 'go-lsp', status: 'SKIP', attempts: 1 },
        { name: 'tray', status: 'EXCLUDED', attempts: 0 },
        { name: 'scrollback-inrun', status: 'QUARANTINED-FAIL', attempts: 1 },
        { name: 'quit-guard', status: 'FAIL', attempts: 2 },
        { name: 'net-c2', status: 'TIMEOUT', attempts: 1 },
        { name: 'mf-files', status: 'INFRA', attempts: 0 },
        { name: 'quit-guard', status: 'FAIL', attempts: 2 },
      ],
    };
    expect(rerunNames(result)).toEqual({
      names: ['mf-files', 'net-c2', 'quit-guard', 'theme-first-paint'],
    });
    expect(rerunNames({ results: [{ name: 'cwd', status: 'PASS', attempts: 1 }] })).toEqual({
      names: [],
    });
  });

  it('for an affected run, reruns its set minus the clean rows, including scenarios with no row', () => {
    const result = {
      affected: { kind: 'names', names: ['cwd', 'quit-guard', 'theme-first-paint'] },
      results: [
        { name: 'cwd', status: 'PASS', attempts: 1 },
        { name: 'quit-guard', status: 'FLAKY', attempts: 2 },
      ],
    };
    expect(rerunNames(result)).toEqual({ names: ['quit-guard', 'theme-first-paint'] });
    expect(rerunNames({ ...result, results: [] })).toEqual({
      names: ['cwd', 'quit-guard', 'theme-first-paint'],
    });
  });

  it('refuses a run with no usable result instead of reporting nothing to rerun', () => {
    for (const bad of [
      null,
      {},
      { results: [] },
      { results: [{ name: 'cwd', status: 'PASS', attempts: 1 }], prepare: 'failure' },
    ]) {
      expect(rerunNames(bad)).toHaveProperty('error');
    }
  });

  it("refuses a run whose tree is not HEAD's", () => {
    const tree = 'a'.repeat(40);
    expect(rerunRefusal({ runTree: tree, headTree: tree, runId: 1 })).toBeNull();
    expect(rerunRefusal({ runTree: 'b'.repeat(40), headTree: tree, runId: 1 })).toMatch(
      /tested tree bbbbbbb, but HEAD's tree is aaaaaaa/,
    );
    expect(rerunRefusal({ runTree: null, headTree: tree, runId: 1 })).toMatch(/could not resolve/);
  });
});

describe('affected selection key', () => {
  it('is keyed by the diff base', () => {
    const o = { full: false, names: [], affected: true, base: 'abcdef1234', verify: true };
    expect(selectionKey(o)).toBe('a-abcdef1');
    expect(selectionKey({ ...o, verify: false })).toBe('a-abcdef1-nv');
  });
});

describe('run correlation', () => {
  it('the nonce carries the selection key through the run title', () => {
    const key = selectionKey({ full: false, names: ['a', 'b'], verify: true });
    expect(key).toMatch(/^n-[0-9a-f]{8}$/);
    expect(selectionKey({ full: true, names: [], verify: false })).toBe('full-nv');
    expect(parseTitle(`e2e names ${makeNonce(key, 'deadbeef', lane)}`)).toEqual({
      selection: 'names',
      nonce: `${key}.${lane}.deadbeef`,
      lane,
      selKey: key,
    });
    expect(parseTitle('something else')).toBeNull();
  });

  it('same sha and selection → attach', () => {
    const r = run({ displayTitle: namesTitle });
    expect(matchInFlight([r], { sha: 'sha1', selKey: 'n-12345678', full: false, lane })).toEqual({
      attach: r,
    });
  });

  it('--full with a full run in flight at another sha → waitFor', () => {
    const r = run({ headSha: 'other' });
    expect(matchInFlight([r], { sha: 'sha1', selKey: 'full', full: true, lane })).toEqual({
      waitFor: r,
    });
  });

  it('only supersedes older tool runs with the same worktree marker and matching ref', () => {
    const old = run({ displayTitle: namesTitle });
    const newer = run({
      databaseId: 8,
      displayTitle: namesTitle,
      headSha: 'sha2',
      headBranch: 'ci/e2e/sha2-deadbeef',
    });
    expect(
      supersededRuns(
        [
          old,
          run({ databaseId: 2, displayTitle: namesTitle.replace(lane, 'b'.repeat(32)) }),
          run({ databaseId: 3, displayTitle: namesTitle, event: 'schedule' }),
          run({ databaseId: 4, displayTitle: namesTitle, headBranch: 'main' }),
          run({ databaseId: 5, displayTitle: namesTitle, status: 'completed' }),
          run({ databaseId: 9, displayTitle: namesTitle }),
        ],
        { lane, newer },
      ),
    ).toEqual([old]);
  });

  it('attaches to an equivalent dispatch in another lane only if the selection matches', () => {
    const other = run({ displayTitle: namesTitle.replace(lane, 'b'.repeat(32)) });
    const input = { sha: 'sha1', selKey: 'n-12345678', full: false, lane };
    expect(matchInFlight([other], input)).toEqual({ attach: other });
    expect(matchInFlight([other], { ...input, selKey: 'n-87654321' })).toEqual({ dispatch: true });
    const older = run({
      displayTitle: namesTitle,
      headSha: 'older',
      headBranch: 'ci/e2e/older-deadbeef',
      databaseId: 0,
    });
    expect(supersededRuns([older], { lane, newer: other })).toEqual([]);
  });

  it('lets independent named and full runs at the same sha finish', () => {
    const runs = [
      run({ databaseId: 1, displayTitle: namesTitle }),
      run({ databaseId: 2, displayTitle: namesTitle.replace('12345678', '87654321') }),
      run({ databaseId: 3, displayTitle: `e2e full full.${lane}.deadbeef` }),
      run({ databaseId: 4, displayTitle: namesTitle }),
    ];
    for (const newer of runs) {
      expect(supersededRuns(runs, { lane, newer })).toEqual([]);
    }
  });

  it('only a full dispatch can replace a different selection at an older sha', () => {
    const old = run({ displayTitle: namesTitle });
    const newer = run({
      databaseId: 8,
      displayTitle: `e2e full full.${lane}.deadbeef`,
      headSha: 'sha2',
      headBranch: 'ci/e2e/sha2-deadbeef',
    });
    expect(supersededRuns([old], { lane, newer })).toEqual([old]);
    expect(supersededRuns([newer], { lane, newer: { ...old, databaseId: 9 } })).toEqual([]);
    const differentSelection = { ...old, displayTitle: namesTitle.replace('12345678', '87654321') };
    expect(
      supersededRuns([differentSelection], { lane, newer: { ...newer, displayTitle: namesTitle } }),
    ).toEqual([]);
  });

  it('names at a different sha → dispatch; completed runs are ignored', () => {
    const r = run({ displayTitle: namesTitle, headSha: 'other' });
    expect(matchInFlight([r], { sha: 'sha1', selKey: 'n-12345678', full: false, lane })).toEqual({
      dispatch: true,
    });
    const done = run({ status: 'completed' });
    expect(matchInFlight([done], { sha: 'sha1', selKey: 'full', full: true, lane })).toEqual({
      dispatch: true,
    });
  });
});

describe('runState', () => {
  const job = (name: string, status: string) => ({ name, status });
  it('maps a canned gh run view to the spec states', () => {
    expect(runState({ status: 'queued' })).toBe('queued');
    expect(runState({ status: 'in_progress', jobs: [job('prepare', 'in_progress')] })).toBe(
      'preparing',
    );
    expect(
      runState({
        status: 'in_progress',
        jobs: [
          job('prepare', 'completed'),
          job('shard 1', 'completed'),
          job('shard 2', 'in_progress'),
        ],
      }),
    ).toBe('running 1/2');
    expect(
      runState({
        status: 'in_progress',
        jobs: [
          job('prepare', 'completed'),
          job('shard 1', 'completed'),
          job('report', 'in_progress'),
        ],
      }),
    ).toBe('reporting');
    expect(
      runState({
        status: 'queued',
        jobs: [job('prepare', 'completed'), job('shard 1', 'completed'), job('report', 'queued')],
      }),
    ).toBe('reporting');
    expect(runState({ status: 'completed' })).toBe('completed');
  });
});

describe('verdict', () => {
  it('a cancelled conclusion beats result.json; a missing result is infra', () => {
    expect(finalStatus('cancelled', { status: 'passed' })).toBe('cancelled');
    expect(finalStatus('failure', null)).toBe('infra-error');
    expect(finalStatus('failure', { status: 'failed' })).toBe('failed');
  });

  it.each([
    ['passed', 0],
    ['flaky', 1],
    ['failed', 1],
    ['infra-error', 2],
    ['cancelled', 2],
    ['timed-out', 2],
  ])('%s → exit %i', (status, code) => {
    expect(exitCodeFor(status)).toBe(code);
  });

  it('prints run-smoke style lines, exclusions with reasons, and the INFRA re-run line', () => {
    const out = formatResults({
      status: 'failed',
      sha: 'abcdef123',
      verify: 'success',
      rerun: 'npm run e2e:remote -- c (at abcdef1)',
      results: [
        { name: 'a', status: 'PASS', seconds: 12.3, shard: 3 },
        { name: 'b', status: 'FAIL', seconds: 4, shard: 1, artifact: 'https://art' },
        { name: 'z', status: 'EXCLUDED', seconds: 0, shard: null, reason: 'focus' },
      ],
    });
    expect(out).toContain('  a ... ✓ PASS (12.3s) [s3]');
    expect(out).toContain('  b ... ✗ FAIL (4s) [s1]');
    expect(out).toContain('  z ... - EXCLUDED (0s) — focus; run locally: npm run e2e -- z');
    expect(out).toContain('artifacts: https://art');
    expect(out).toContain('re-run the INFRA scenarios: npm run e2e:remote -- c (at abcdef1)');
  });

  it('prints quarantined failures, failures the last nightly shared, and quarantine candidates', () => {
    const out = formatResults({
      status: 'failed',
      sha: 'abcdef123',
      lastNightlySha: 'feedbeef99',
      quarantineCandidates: [{ name: 'multi-repo', count: 4, last: '2026-09-30T08:00:00Z' }],
      warnings: ['q: quarantined > 14 days (since 2026-09-10) — re-check'],
      results: [
        { name: 'q', status: 'QUARANTINED-FAIL', seconds: 5, shard: 2 },
        { name: 'b', status: 'FAIL', seconds: 4, shard: 1, alsoFailingOnNightly: true },
      ],
    });
    expect(out).toContain('  q ... q QUARANTINED-FAIL (5s) [s2]');
    expect(out).toContain('  warning: q: quarantined > 14 days (since 2026-09-10) — re-check');
    expect(out).toContain('  b ... ✗ FAIL (4s) [s1] (also failing on the last nightly, feedbee)');
    expect(out).toContain(
      'quarantine candidate: multi-repo (FLAKY 4 in 14 days); quarantine via test/e2e/quarantine.json',
    );
  });

  it('prints per-scenario pass rates when rows carry attempt', () => {
    const results = Array.from({ length: 20 }, (_, i) => ({
      name: 'go-lsp',
      status: i === 3 ? 'FAIL' : 'PASS',
      seconds: 1,
      shard: 1,
      attempt: i + 1,
    }));
    const out = formatResults({ status: 'failed', sha: 'abcdef123', results });
    expect(out).toContain('go-lsp  19/20');
    expect(out).toContain('FAIL@1#4');
  });
});

describe('checkExclusions', () => {
  const exclusions = { x: 'needs focus', y: 'too slow' };

  it('nothing excluded → nothing to say', () => {
    expect(checkExclusions(['a', 'b'], exclusions)).toEqual({});
  });

  it('some excluded → a notice naming each with its local command', () => {
    const r = checkExclusions(['a', 'x'], exclusions);
    expect(r).not.toHaveProperty('refuse');
    expect(r.notice).toContain('x: needs focus');
    expect(r.notice).toContain('npm run e2e -- x');
    expect(r.notice).not.toContain('npm run e2e -- a');
  });

  it('all excluded → refuse, with a local command per name', () => {
    const r = checkExclusions(['x', 'y'], exclusions);
    expect(r).not.toHaveProperty('notice');
    expect(r.refuse).toContain('npm run e2e -- x');
    expect(r.refuse).toContain('npm run e2e -- y');
  });
});

const GH_502 =
  'gh run view 1 --json status failed (1): HTTP 502: Server Error (https://api.github.com/repos/o/r/actions/runs/1/jobs?per_page=100)';

describe('isTransientGhError', () => {
  it.each([
    GH_502,
    'HTTP 503: Service Unavailable',
    'HTTP 429: Too Many Requests',
    'You have exceeded a secondary rate limit',
    'read tcp 10.0.0.1:5000->140.82.1.1:443: read: connection reset by peer',
    'error connecting to api.github.com: ECONNRESET',
    'connect ETIMEDOUT 140.82.1.1:443',
    'net/http: TLS handshake timeout',
    'Get "https://api.github.com/": context deadline exceeded (Client.Timeout exceeded)',
  ])('retries %s', (m) => expect(isTransientGhError(m)).toBe(true));

  it.each([
    'gh run view 1 failed (1): HTTP 404: Not Found (https://api.github.com/repos/o/r/actions/runs/1)',
    'HTTP 401: Bad credentials',
    'HTTP 403: Resource not accessible by integration',
    'HTTP 422: Validation Failed',
    'no artifact matches any of the names or patterns provided',
    'gh auth login required',
  ])('fails fast on %s', (m) => expect(isTransientGhError(m)).toBe(false));
});

describe('withGhRetry', () => {
  const quiet = () => {
    const delays: number[] = [];
    return { delays, sleep: async (ms: number) => void delays.push(ms), onRetry: () => {} };
  };

  it('returns the success after two transient failures, backing off', async () => {
    const q = quiet();
    let calls = 0;
    const out = await withGhRetry(() => {
      if (++calls <= 2) throw new Error(GH_502);
      return 'ok';
    }, q);
    expect(out).toBe('ok');
    expect(calls).toBe(3);
    expect(q.delays).toEqual([2000, 4000]);
  });

  it('throws the last error after the attempt budget, delays capped', async () => {
    const q = quiet();
    let calls = 0;
    const always = () => {
      calls++;
      throw new Error(GH_502);
    };
    await expect(withGhRetry(always, { ...q, attempts: 7 })).rejects.toThrow('HTTP 502');
    expect(calls).toBe(7);
    expect(q.delays).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('defaults to 5 attempts', async () => {
    const q = quiet();
    let calls = 0;
    await expect(
      withGhRetry(() => {
        calls++;
        throw new Error('HTTP 504: Gateway Timeout');
      }, q),
    ).rejects.toThrow('504');
    expect(calls).toBe(5);
  });

  it('does not retry a non-transient failure', async () => {
    const q = quiet();
    let calls = 0;
    await expect(
      withGhRetry(() => {
        calls++;
        throw new Error('HTTP 404: Not Found');
      }, q),
    ).rejects.toThrow('404');
    expect(calls).toBe(1);
    expect(q.delays).toEqual([]);
  });

  it('reports each retry', async () => {
    const seen: [number, number][] = [];
    let calls = 0;
    await withGhRetry(
      () => {
        if (++calls === 1) throw new Error(GH_502);
        return 1;
      },
      {
        sleep: async () => {},
        onRetry: (_e, attempt, delayMs) => void seen.push([attempt, delayMs]),
      },
    );
    expect(seen).toEqual([[1, 2000]]);
  });
});

describe('no leftover green-flake status name', () => {
  it('owned runner sources do not contain the old alias', () => {
    const needle = ['flaky', 'passed'].join('-');
    const files = [
      'tools/verification/e2e-remote-lib.mjs',
      'tools/verification/e2e-remote.mjs',
      'test/e2e/ci/ci-merge-results.mjs',
      'test/e2e/run-smoke.mjs',
      'test/e2e/smoke-select.mjs',
    ];
    for (const f of files) {
      expect(readFileSync(f, 'utf8'), f).not.toContain(needle);
    }
  });
});
