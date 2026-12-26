/**
 * Host-side language-server helpers shared by every LSP scenario: the bridge call, process-tree
 * snapshots, status waits, the host's trust flow and an install probe
 * (docs/plans/2026-10-08-language-coverage.plan.md Task B5.1).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observe, openDoc, pointOn } from '../goto-matrix.mjs';
import { assert, REPO } from '../harness.mjs';

const require = createRequire(import.meta.url);

export const lsp = (page, msg) => page.evaluate((m) => window.agentDeck.lsp(m), msg);

export const endsWith = (p, suffix) => (p ?? '').toLowerCase().endsWith(suffix.toLowerCase());

/** `observe` until `pred` holds or `ms` runs out; returns the last observation either way. */
export async function waitObserved(page, pred, ms) {
  const deadline = Date.now() + ms;
  let last = await observe(page);
  while (Date.now() < deadline) {
    if (pred(last)) return last;
    await page.waitForTimeout(150);
    last = await observe(page);
  }
  return last;
}

export function errorToasts(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.toast--error .toast__msg, .toast.error')).map(
      (e) => e.textContent,
    ),
  );
}

/** Hover `token` with a real mouse and return the first hover text containing `needle`. */
export async function hoverText(page, path, token, needle) {
  const hp = await pointOn(page, path, token);
  await page.mouse.move(hp.x - 60, hp.y + 60);
  await page.mouse.move(hp.x, hp.y, { steps: 4 });
  const text = await page
    .waitForFunction(
      (want) =>
        [...document.querySelectorAll('.monaco-hover')]
          .map((e) => e.textContent ?? '')
          .find((t) => t.includes(want)) ?? null,
      needle,
      { timeout: 30_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => null);
  await page.mouse.move(5, 5);
  return text;
}

/** The breadcrumb bar's symbol segments once one equals `symbol`, or null. */
export function breadcrumbWith(page, symbol) {
  return page
    .waitForFunction(
      (want) => {
        const segs = [...document.querySelectorAll('.breadcrumb-bar__seg--symbol')].map(
          (b) => b.lastChild?.textContent ?? '',
        );
        return segs.some((s) => s === want || s.startsWith(`${want}(`)) ? segs : null;
      },
      symbol,
      { timeout: 30_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => null);
}

/** Every live process. `lstart` is the start time, so a reused pid is told apart the same way. */
function processList() {
  if (process.platform !== 'win32') {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,lstart=,comm='], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.split('\n').flatMap((line) => {
      const m =
        /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4})\s+(.+?)\s*$/.exec(line);
      if (!m) return [];
      return [
        {
          ProcessId: Number(m[1]),
          ParentProcessId: Number(m[2]),
          Name: m[4],
          Created: new Date(m[3]).toISOString(),
        },
      ];
    });
  }
  const json = execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,@{n='Created';e={if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') }}} | ConvertTo-Json -Compress",
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(json);
}

/** `pid` and every descendant, by ParentProcessId walk. Windows reuses pids and keeps a dead
 *  parent's id on its children, so a child only counts if it was created after that parent. */
export function recordTree(pid, procs = processList()) {
  const root = procs.find((p) => p.ProcessId === pid);
  const tree = [{ pid, name: root?.Name ?? '?', created: root?.Created ?? null }];
  for (let i = 0; i < tree.length; i++) {
    for (const p of procs) {
      if (p.ParentProcessId !== tree[i].pid || p.ProcessId === tree[i].pid) continue;
      if (tree[i].created && p.Created && p.Created < tree[i].created) continue;
      tree.push({ pid: p.ProcessId, name: p.Name, created: p.Created ?? null });
    }
  }
  return tree;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Same process, not a later one that reused its pid. */
const stillRunning = (entry, procs) =>
  procs.some(
    (p) => p.ProcessId === entry.pid && (entry.created == null || p.Created === entry.created),
  );

export async function survivorsAfter(tree, ms) {
  const deadline = Date.now() + ms;
  let left = tree;
  while (Date.now() < deadline) {
    const procs = processList();
    left = tree.filter((p) => stillRunning(p, procs));
    if (left.length === 0) return [];
    await new Promise((r) => setTimeout(r, 200));
  }
  return left;
}

/** A server status for `languageId` (the PRIMARY id statuses carry) once one is in `state`;
 *  fails early on absent/crashed when waiting for anything else. `match` narrows by root. */
export async function waitServerState(page, languageId, state, log, ms = 30_000, match = null) {
  const t0 = Date.now();
  let snap = null;
  while (Date.now() - t0 < ms) {
    snap = await lsp(page, { type: 'lsp:statusSnapshot' });
    const mine = snap.servers.filter((s) => s.languageId === languageId && (!match || match(s)));
    const hit = mine.find((s) => s.state === state);
    if (hit) {
      log(
        `${languageId} ${state} in ${((Date.now() - t0) / 1000).toFixed(1)}s (pid ${hit.pid}, root ${hit.root})`,
      );
      return hit;
    }
    if (state !== 'absent' && state !== 'crashed') {
      const bad = mine.find((s) => s.state === 'absent' || s.state === 'crashed');
      assert(!bad, `${languageId} server went ${bad?.state}: ${JSON.stringify(bad)}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert(
    false,
    `${languageId} never reached ${state} within ${ms / 1000}s: ${JSON.stringify(snap?.servers)}`,
  );
}

export async function waitServerIdle(page, languageId, log, ms = 30_000, match = null) {
  const t0 = Date.now();
  let idleSince = null;
  let idleKey = null;
  let snap = null;
  while (Date.now() - t0 < ms) {
    snap = await lsp(page, { type: 'lsp:statusSnapshot' });
    const mine = snap.servers.filter((s) => s.languageId === languageId && (!match || match(s)));
    const bad = mine.find((s) => s.state === 'absent' || s.state === 'crashed');
    assert(!bad, `${languageId} server went ${bad?.state}: ${JSON.stringify(bad)}`);
    const failed = mine.find((s) => s.quiescent === true && s.health === 'error');
    assert(!failed, `${languageId} workspace failed: ${JSON.stringify(failed)}`);
    const hit = mine.find((s) => s.state === 'ready' && !s.busy);
    if (hit) {
      if (idleKey !== hit.serverKey) {
        idleKey = hit.serverKey;
        idleSince = Date.now();
      }
      if (Date.now() - idleSince >= 1_000) {
        log(
          `${languageId} idle in ${((Date.now() - t0) / 1000).toFixed(1)}s (pid ${hit.pid}, root ${hit.root})`,
        );
        return hit;
      }
    } else {
      idleSince = null;
      idleKey = null;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert(
    false,
    `${languageId} never reached idle within ${ms / 1000}s: ${JSON.stringify(snap?.servers)}`,
  );
}
/** Definition over the bridge until the server's project load answers it — `ready` means
 *  initialized, and the project may still be loading. */
export async function waitDefinition(page, path, line, character, log, ms) {
  const t0 = Date.now();
  let last = null;
  let n = 0;
  while (Date.now() - t0 < ms) {
    last = await lsp(page, {
      type: 'lsp:request',
      requestId: `def-${++n}`,
      path,
      version: 1,
      op: 'definition',
      line,
      character,
    });
    if (last.kind === 'locations' && last.locations.length > 0) {
      log(`definition answered after ${((Date.now() - t0) / 1000).toFixed(1)}s (${n} asks)`);
      return last;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  assert(false, `no definition within ${ms / 1000}s: ${JSON.stringify(last)}`);
}

/** Trust through the host's own prompt flow — what the prompt's Trust button sends. */
export async function trustViaHost(page, path, languageId, log) {
  const asked = await lsp(page, { type: 'lsp:trustRequest', path, languageId });
  assert(asked.ok, `trust request refused for ${path}`);
  const t0 = Date.now();
  let state = await lsp(page, { type: 'lsp:trustState' });
  while (!state.prompt && Date.now() - t0 < 10_000) {
    await new Promise((r) => setTimeout(r, 100));
    state = await lsp(page, { type: 'lsp:trustState' });
  }
  assert(state.prompt, 'the host raised no trust prompt');
  const answered = await lsp(page, {
    type: 'lsp:trustAnswer',
    promptId: state.prompt.id,
    choice: 'trust',
  });
  assert(answered.ok, 'the host refused the trust answer');
  log(`trusted ${state.prompt.folder} through the host prompt`);
}

/** A cold rustup proxy or clangd can outlast this on a loaded runner; the install step runs each
 *  binary once first (.github/workflows/e2e.yml), so the probe does not pay that cold start. */
const PROBE_TIMEOUT_MS = 30_000;

/** Whether `binary` (a name on PATH, or an absolute path) runs `args` cleanly, and how it failed
 *  if not. The host's own lookup is richer (lsp-registry); this only tells installed from not. */
export function probeServer(binary, args) {
  const t0 = Date.now();
  const r = spawnSync(binary, args, {
    stdio: 'ignore',
    timeout: PROBE_TIMEOUT_MS,
    windowsHide: true,
  });
  return {
    ok: r.status === 0,
    status: r.status,
    signal: r.signal,
    ms: Date.now() - t0,
    error: r.error?.code ?? null,
  };
}

export const serverInstalled = (binary, args) => probeServer(binary, args).ok;

/** The host's own resolver, bundled once per process: a second copy of its search rules drifts. */
let hostLookup;
function loadHostLookup() {
  if (hostLookup) return hostLookup;
  const dir = mkdtempSync(join(tmpdir(), 'conduit-lsp-lookup-'));
  try {
    const bundle = join(dir, 'lookup.cjs');
    require('esbuild').buildSync({
      stdin: {
        contents: [
          "export { resolveServerBinary } from './packages/workspace/lsp/lsp-binary.ts';",
          "export { LANGUAGE_SERVERS } from './packages/workspace/lsp/lsp-registry.ts';",
          "export { createLspSearchContext } from './packages/node-support/workbench/lsp-search-context.ts';",
        ].join('\n'),
        resolveDir: REPO,
        loader: 'ts',
      },
      outfile: bundle,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    });
    hostLookup = require(bundle);
    return hostLookup;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Whether the host would find `languageId`'s server, decided by the host's own
 * `resolveServerBinary` with the host's own SearchContext (electron/lsp-search-context.ts: PATH,
 * the spec's extra dirs such as ~/.cargo/bin or the fixed LLVM dirs, and its version probe). No
 * deadline of the test's own: spawning `where` under one timed out on a stalled runner. Shaped like
 * probeServer's result; a binary found but failing its version probe is told apart from none.
 */
export async function hostResolves(languageId) {
  const { resolveServerBinary, LANGUAGE_SERVERS, createLspSearchContext } = loadHostLookup();
  const spec = LANGUAGE_SERVERS.find((s) => s.languageIds.includes(languageId));
  assert(spec, `no language server registered for ${languageId}`);
  const ctx = createLspSearchContext();
  let probe = null;
  const t0 = Date.now();
  const found = await resolveServerBinary(spec, {
    ...ctx,
    execFile: (file, args, o) =>
      ctx.execFile(file, args, o).catch((e) => {
        probe = { path: file, detail: e?.message || String(e) };
        throw e;
      }),
  });
  const ms = Date.now() - t0;
  if (found) return { ok: true, path: found.binary, status: 0, signal: null, ms, error: null };
  if (probe) return { ok: false, status: null, signal: null, ms, error: 'PROBE', ...probe };
  return { ok: false, status: null, signal: null, ms, error: 'ENOENT' };
}

/** Fails naming each `[name, probe]` that did not run and why, so a precheck says which binary. */
export function assertInstalled(probes, what) {
  const failing = probes
    .filter(([, p]) => !p.ok)
    .map(([name, p]) => `${name}: ${describeProbe(p)}`);
  assert(failing.length === 0, `${what}: ${failing.join('; ')}`);
}

function describeProbe(p) {
  if (p.error === 'ETIMEDOUT') return `timed out after ${PROBE_TIMEOUT_MS} ms`;
  if (p.error === 'ENOENT') return 'not found';
  if (p.error === 'PROBE') return `found at ${p.path}, but its version probe failed: ${p.detail}`;
  if (p.signal) return `killed by ${p.signal} after ${p.ms} ms`;
  return `exited ${p.status} after ${p.ms} ms`;
}

// ── Residency (docs/plans/2026-10-08-language-coverage.plan.md Task C4.2) ──

/** packages/node-support/workbench/lsp-residency.ts EVICT_MIN_HIDDEN_MS — never shortened by a hook (plan C4.2). */
export const EVICT_MIN_HIDDEN_MS = 60_000;
const HEAVY = new Set(['rust', 'cpp', 'csharp']);
const LIVE = new Set(['starting', 'loading', 'ready', 'restarting']);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Live server statuses (the snapshot drops stopped ones) for `languageId`. */
export async function liveServers(page, languageId) {
  const snap = await lsp(page, { type: 'lsp:statusSnapshot' });
  return snap.servers.filter((s) => s.languageId === languageId && LIVE.has(s.state));
}

/** Every 250 ms: record each heavy server the host reports, and count how many are still alive —
 *  a server being alive while ANY process of its tree is, so an evictee still exiting counts, and
 *  so does the real rust-analyzer behind the rustup proxy the host spawned (AC-C1). Trees are
 *  re-walked about once a second; a server whose whole tree is gone is dropped.
 *
 *  A process is its pid AND its creation time. Windows hands a freed pid to a new process within
 *  seconds on a runner, so a short-lived child of rust-analyzer's startup (cargo, rustc) whose pid
 *  is reused can keep the evicted rust tree "alive" for the rest of a run. So a pid seen dead is
 *  dropped for good, every walk checks the creation time, a child must be younger than its parent
 *  (ParentProcessId outlives the parent), and a count over the cap is re-walked before it counts. */
export function heavySampler(page, log) {
  /** server pid → { lang, procs: pid → { name, created } } (`created` null until first walk) */
  const servers = new Map();
  const langs = new Set();
  let maxAlive = 0;
  let samples = 0;
  let stopped = false;
  let lastLine = '';
  let lastOver = '';
  const walk = () => {
    const byPid = new Map(processList().map((p) => [p.ProcessId, p]));
    for (const srv of servers.values()) {
      for (const [pid, rec] of srv.procs) {
        const now = byPid.get(pid);
        if (now && rec.created === null)
          Object.assign(rec, { name: now.Name, created: now.Created });
        if (!now || now.Created !== rec.created) {
          if (now) log(`pid ${pid} (was ${rec.name}) is now ${now.Name}: not this server's`);
          srv.procs.delete(pid);
        }
      }
      const queue = [...srv.procs.keys()];
      while (queue.length > 0) {
        const parent = srv.procs.get(queue.shift());
        for (const p of byPid.values()) {
          if (srv.procs.has(p.ProcessId) || p.ParentProcessId !== parent.pid) continue;
          if (p.Created < parent.created) continue;
          srv.procs.set(p.ProcessId, { pid: p.ProcessId, name: p.Name, created: p.Created });
          queue.push(p.ProcessId);
        }
      }
    }
  };
  const prune = () => {
    for (const [root, srv] of servers) {
      for (const pid of srv.procs.keys()) if (!alive(pid)) srv.procs.delete(pid);
      if (srv.procs.size === 0) servers.delete(root);
    }
  };
  const done = (async () => {
    while (!stopped) {
      const snap = await lsp(page, { type: 'lsp:statusSnapshot' }).catch(() => null);
      for (const s of snap?.servers ?? []) {
        if (!HEAVY.has(s.languageId) || s.pid === null || servers.has(s.pid)) continue;
        const procs = new Map([[s.pid, { pid: s.pid, name: s.languageId, created: null }]]);
        servers.set(s.pid, { lang: s.languageId, procs });
        langs.add(s.languageId);
      }
      prune();
      if (servers.size > 0 && (samples % 4 === 0 || servers.size > 2)) {
        walk();
        prune();
      }
      const over =
        servers.size > 2
          ? [...servers.values()]
              .map(
                (srv) => `${srv.lang}: ${[...srv.procs.values()].map((p) => `${p.name}#${p.pid}`)}`,
              )
              .join(' | ')
          : '';
      if (over && over !== lastOver) log(`over the cap → ${over}`);
      lastOver = over;
      maxAlive = Math.max(maxAlive, servers.size);
      samples++;
      const line = [...servers]
        .map(([root, srv]) => `${srv.lang}:${root}(+${srv.procs.size - 1})`)
        .join(' ');
      if (line !== lastLine) {
        log(`heavy servers alive → [${line}]`);
        lastLine = line;
      }
      await sleep(250);
    }
  })();
  return {
    async stop() {
      stopped = true;
      await done;
      return { maxAlive, samples, langs: [...langs] };
    },
  };
}

/** Working set (MB) of each pid, for the run's measured numbers. */
export function workingSetsMb(pids) {
  if (pids.length === 0) return {};
  if (process.platform !== 'win32') {
    // ps exits 1 when none of the pids is alive; the rows it did print still count.
    const rows = spawnSync('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { encoding: 'utf8' });
    return Object.fromEntries(
      (rows.stdout ?? '')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [pid, rssKb] = l.trim().split(/\s+/).map(Number);
          return [pid, Math.round(rssKb / 1024)];
        }),
    );
  }
  const out = execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $([math]::Round($_.WorkingSet64 / 1MB))" }`,
    ],
    { encoding: 'utf8' },
  );
  return Object.fromEntries(
    out
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.split(' ').map(Number)),
  );
}

/** AC-C1's setup: `.rs` shown (t0), `.cpp` shown (t1), then — once `.rs` has been hidden 61 s —
 *  `.cs` opened from the `.cpp` tab. Asserts rust-analyzer was evicted (the LRU), clangd kept
 *  (hidden ~0 s, hysteresis) and csharp-ls started. `fx` holds the three fixtures' paths. */
export async function reachRustEvicted(app, page, sid, fx, log) {
  await openDoc(app, page, sid, fx.rs.lib);
  await openDoc(app, page, sid, fx.rs.main);
  const rust = await waitServerState(page, 'rust', 'ready', log, 90_000);
  await openDoc(app, page, sid, fx.cpp.main);
  const t1 = Date.now();
  const cpp = await waitServerState(page, 'cpp', 'ready', log, 60_000);
  log(`working sets (MB) rust+cpp → ${JSON.stringify(workingSetsMb([rust.pid, cpp.pid]))}`);
  await sleep(Math.max(0, t1 + EVICT_MIN_HIDDEN_MS + 1_000 - Date.now()));
  await openDoc(app, page, sid, fx.cs.program);
  const shownCs = Date.now();
  let cs = [];
  let rustLeft = [rust];
  while (Date.now() - shownCs < 20_000) {
    cs = (await liveServers(page, 'csharp')).filter((s) => s.pid !== null);
    rustLeft = await liveServers(page, 'rust');
    if (cs.length > 0 && rustLeft.length === 0) break;
    await sleep(250);
  }
  log(`after .cs: rust ${JSON.stringify(rustLeft)} csharp ${JSON.stringify(cs)}`);
  assert(rustLeft.length === 0, `rust-analyzer (LRU, hidden 61 s) was not evicted`);
  assert(cs.length === 1, 'csharp-ls did not start');
  const cppNow = await liveServers(page, 'cpp');
  assert(
    cppNow.length === 1 && cppNow[0].pid === cpp.pid,
    `clangd (hidden < 60 s) was not kept: ${JSON.stringify(cppNow)}`,
  );
  log(`working sets (MB) cpp+cs → ${JSON.stringify(workingSetsMb([cpp.pid, cs[0].pid]))}`);
  return { shownCs, cpp: cpp.pid, cs: cs[0].pid };
}
