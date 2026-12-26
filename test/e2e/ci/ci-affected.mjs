/**
 * `--affected`: which e2e scenarios a diff needs (spec docs/specs/archive/2026-09-29-remote-e2e-lean-loop.md
 * §B2, rules in order). `e2e:remote` applies only the first two rules client-side; the `prepare` job
 * of .github/workflows/e2e.yml runs this file as a CLI, which applies all of them.
 *
 * CLI: `node test/e2e/ci/ci-affected.mjs <base sha | ''> <coverage-map.json> <out.json>`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { discoverScenarios } from '../scenario-catalog.mjs';

// Cross-cutting code: every scenario depends on it whether or not the coverage map credits it, and a
// removed route or reshaped message breaks scenarios that never ran the changed lines (CON-25,
// 2026-11-18). Shared shapes, host route tables, the app↔server channel, and launch/quit.
const sharedFixtures = /^test\/fixtures\/(plan-identity\.md|sample\.pdf)$/;
const FULL = [
  sharedFixtures,
  /^packages\/(protocol|runtime|node-support|git)\//,
  /^apps\/(web|cloud)\//,
  /^apps\/desktop\/main\/main\.ts$/,
  /^apps\/engine\/network\//,
  /^packages\/workspace\/contracts\//,
  /^packages\/workspace\/protocol\.ts$/,
  /^packages\/workspace\/settings\.ts$/,
  /^apps\/engine\/sessions\/session-migration\.ts$/,
  /^packages\/client\/workbench\/start-routes\.ts$/,
  /^packages\/client\/(bridge|messages\/message-bus|host-request)\.ts$/,
  /^apps\/desktop\/preload\/index\.ts$/,
  /^apps\/desktop\/main\/(quit-stop|relaunch|preview-protocol)\.ts$/,
  /^packages\/workspace\/workbench\/app-session-store\.ts$/,
  /^apps\/desktop\/main\/engine\/(server-(calls|client|events|lifecycle)|workbench-client|runtime-layout)\.ts$/,
  /^apps\/desktop\/main\/shell\/window-session-close\.ts$/,
  /^apps\/engine\/(main|compose|services|supervise)\.ts$/,
  /^apps\/engine\/domain\/index\.ts$/,
  /^apps\/engine\/(transport|lifecycle)\//,
  /^apps\/engine\/workbench\/(host|module|part|reach|outbox)\.ts$/,
  /^apps\/engine\/workbench\/preview\//,
  /^tools\/build\/(esbuild|bundle-boundaries|monaco-dompurify)\.mjs$/,
  /^package(-lock)?\.json$/,
  /^\.github\/workflows\/e2e\.yml$/,
];
// Shipped or read by scenarios at runtime, whatever the extension (skills' SKILL.md, fixtures).
const NEVER_IRRELEVANT = [
  /^test\/e2e\/fixtures\//,
  sharedFixtures,
  /^apps\/(desktop|engine)\/resources\//,
  /^CHANGELOG\.md$/,
];
const IRRELEVANT = [
  /^test\/(unit|repository)\//,
  /^docs\//,
  /\.md$/i,
  /^designs\//,
  /^\.conduit\//,
];
const CODE = /\.tsx?$/;
/** 3: entries carry `alwaysRun`; a schema-2 map can't say which scenarios need it. */
export const MAP_SCHEMA = 3;

const SCENARIO_PATH = /^test\/e2e\/(?:scenarios\/(?:[^/]+\/)*)?([^/]+)\.e2e\.mjs$/;
const IMPORT_ONLY_HELPERS = [
  'net-helpers.mjs',
  'permissions-policy-helpers.mjs',
  'policy-assignment-helpers.mjs',
  'conduit-mcp-helpers.mjs',
].map((file) => `helpers/${file}`);
// Only the Mac and Linux jobs run these.
export const OTHER_PLATFORM_FILES = [
  'mac-installed-app',
  'mac-signed-update',
  'platform-results',
].map((name) => `${name}.mjs`);
const LOCAL_IMPORT =
  /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\bnew\s+URL\s*\(\s*)['"](\.\.?\/[^'"]+\.mjs)['"]/g;
const MCP_PATH =
  /^(apps\/engine|packages\/workspace)\/conduit-mcp\/(requests\/(request-service|remote-requests)|request-types|remote-routing|control-tools|tools)\.ts$/;
const UPDATES = /^(settings-release-notes$|update-|markdown-(viewer|search|toc-collapse)$)/;

function dependentFiles(imports, seeds) {
  const dependents = new Set(seeds);
  for (const dependency of dependents) {
    for (const [file, edges] of Object.entries(imports)) {
      if (edges.includes(dependency)) dependents.add(file);
    }
  }
  return dependents;
}

export function registeredToolNames(dir) {
  const read = (path) => readFileSync(join(dir, '../..', path), 'utf8');
  const schemas = read('apps/engine/conduit-mcp/tool-schemas.ts');
  // The schemas of these tools are made in a loop over this list, so they hold no name of their own.
  const cloud = /\bCLOUD_TOOL_NAMES = \[([^\]]*)\]/.exec(
    read('packages/workspace/contracts/library.ts'),
  );
  if (!cloud) throw new Error('CLOUD_TOOL_NAMES not found in contracts/library.ts');
  return [
    ...schemas.matchAll(/^\s*name:\s*['"]([a-z][a-z_]+)['"],?\s*$/gm),
    ...cloud[1].matchAll(/['"]([a-z][a-z_]+)['"]/g),
  ].map((match) => match[1]);
}

export function scenarioUsage(dir, toolNames = registeredToolNames(dir)) {
  if (!toolNames.length) throw new Error('No MCP tool names found in the tool schema registry');
  const mcpUse = new RegExp(`\\b(?:callTool|startCall|${toolNames.join('|')})\\b`);
  const imports = {};
  const mcp = [...IMPORT_ONLY_HELPERS];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
    const fullPath = join(entry.parentPath, entry.name);
    const file = relative(dir, fullPath).split(sep).join('/');
    const source = readFileSync(fullPath, 'utf8');
    // A file can also be run by path, so one named in any string counts as used.
    const named = OTHER_PLATFORM_FILES.filter(
      (other) =>
        other !== file && new RegExp(`['"\`/]${other.replace('.', '\\.')}['"\`]`).test(source),
    );
    imports[file] = [
      ...[...source.matchAll(LOCAL_IMPORT)].map((match) =>
        posix.join(posix.dirname(file), match[1]),
      ),
      ...named,
    ];
    if (mcpUse.test(source)) mcp.push(file);
  }
  return { imports, mcp: [...dependentFiles(imports, mcp)] };
}

/** Holds only while nothing else in test/e2e imports or names the file: then the Windows suite can't load it. */
export function runsOnlyElsewhere(path, imports) {
  const file = path.replace(/^test\/e2e\//, '');
  return (
    OTHER_PLATFORM_FILES.includes(file) &&
    [...dependentFiles(imports, [file])].every((user) => OTHER_PLATFORM_FILES.includes(user))
  );
}

function scenarioPath(ctx, name) {
  return ctx.scenarioPaths?.get(name) ?? `${name}.e2e.mjs`;
}

function testSelection({ path, versionOnly }, ctx) {
  const { all, usage } = ctx;
  if (versionOnly) return all.filter((name) => UPDATES.test(name));
  const direct = SCENARIO_PATH.exec(path);
  if (direct) return all.includes(direct[1]) ? [direct[1]] : [];
  if (usage && runsOnlyElsewhere(path, usage.imports)) return [];
  const helper = path.startsWith('test/e2e/') && path.slice('test/e2e/'.length);
  if (helper && IMPORT_ONLY_HELPERS.includes(helper) && usage) {
    const dependents = dependentFiles(usage.imports, [helper]);
    const names = all.filter((name) => dependents.has(scenarioPath(ctx, name)));
    return names.length ? names : null;
  }
  if (path === 'CHANGELOG.md') return all.filter((name) => UPDATES.test(name));
  return null;
}

function isFullTrigger(path) {
  return FULL.some((re) => re.test(path));
}

export function isE2eIrrelevant(path) {
  if (NEVER_IRRELEVANT.some((re) => re.test(path))) return false;
  if (/\.test\.tsx?$/.test(path)) return true;
  if (path.startsWith('test/e2e/')) return false;
  if (path.startsWith('.github/')) return path !== '.github/workflows/e2e.yml';
  return IRRELEVANT.some((re) => re.test(path));
}

const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * A path as git prints it: C-quoted (`"src/a\tb.ts"`, octal UTF-8 bytes) when it holds a character
 * `core.quotePath=false` still escapes, else verbatim.
 */
function unquotePath(s) {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const bytes = [];
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') {
      bytes.push(...Buffer.from(body[i], 'utf8'));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) {
      bytes.push(Number.parseInt(oct[0], 8));
      i += 3;
    } else {
      bytes.push(C_ESCAPES[body[i + 1]] ?? body.charCodeAt(i + 1));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** `git diff --name-status` output → changes; a rename is a delete plus an add, a copy an add. */
export function parseNameStatus(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const [code, qa, qb] = line.split('\t');
    if (!code || !qa) continue;
    const a = unquotePath(qa);
    const b = qb === undefined ? qb : unquotePath(qb);
    if (code[0] === 'R' || code[0] === 'C') {
      if (code[0] === 'R') out.push({ path: a, status: 'D' });
      out.push({ path: b, status: 'A' });
    } else out.push({ path: a, status: code[0] === 'A' || code[0] === 'D' ? code[0] : 'M' });
  }
  return out;
}

/** A `--- a/x` / `+++ b/x` header's path (prefixes forced by `withMapBuildHunks`), or null. */
function headerPath(line) {
  const rest = unquotePath(line.slice(4).replace(/\t$/, ''));
  return rest === '/dev/null' ? null : rest.slice(2);
}

/**
 * `git diff -U0 --no-renames <map build> HEAD` → per file, the BASE-side hunks: `{ start, count }`
 * are 1-based lines of the map build's copy; `count` 0 is a pure insertion after line `start`.
 * `absent`: the file did not exist in the map build.
 *
 * A hunk's body is skipped by the counts in its `@@ -a,b +c,d @@` header: a removed line `-- x`
 * prints as `--- x`, an added `++ x` as `+++ x`, and read as headers they re-keyed the file.
 */
export function parseZeroContextDiff(text) {
  const out = {};
  let cur = null;
  let oldPath = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of text.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line[0] === '-') oldLeft--;
      else if (line[0] === '+') newLeft--;
      else if (line[0] === ' ') {
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (line.startsWith('diff --git ')) {
      cur = null;
      oldPath = null;
    } else if (line.startsWith('--- ')) {
      oldPath = headerPath(line);
    } else if (line.startsWith('+++ ')) {
      const path = oldPath ?? headerPath(line);
      cur = { absent: oldPath === null, hunks: [] };
      if (path) out[path] = cur;
    } else if (cur && line.startsWith('@@ ')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (m) {
        const count = m[2] === undefined ? 1 : Number(m[2]);
        cur.hunks.push({ start: Number(m[1]), count });
        oldLeft = count;
        newLeft = m[3] === undefined ? 1 : Number(m[3]);
      }
    }
  }
  return out;
}

/**
 * Current-build spans per file: `{ from, to, scenario }`. An entry kept from an older nightly (its
 * scenario failed since) is in that build's line numbers, so it credits no line here.
 */
function spansByFile(map, known) {
  const byFile = new Map();
  const older = [];
  const always = [];
  for (const [scenario, entry] of Object.entries(map.scenarios)) {
    if (!known.has(scenario)) continue;
    if (entry.alwaysRun) always.push(scenario);
    if (entry.builtFrom !== map.builtFrom) {
      older.push(scenario);
      continue;
    }
    for (const [file, spans] of Object.entries(entry.files)) {
      const list = byFile.get(file) ?? [];
      for (const [from, to] of spans) list.push({ from, to, scenario });
      byFile.set(file, list);
    }
  }
  return { byFile, older, always };
}

/**
 * Scenarios whose credited spans hold every changed base line, or the first line none holds. An
 * insertion after line `a` is inside a function only if one span holds both `a` and `a + 1`.
 */
function scenariosForHunks(hunks, spans) {
  const names = new Set();
  const take = (hits) => {
    for (const s of hits) names.add(s.scenario);
    return hits.length > 0;
  };
  for (const { start, count } of hunks) {
    if (count === 0) {
      if (!take(spans.filter((s) => s.from <= start && start + 1 <= s.to))) {
        return { outside: `${start}+` };
      }
      continue;
    }
    for (let line = start; line < start + count; line++) {
      if (!take(spans.filter((s) => s.from <= line && line <= s.to))) return { outside: line };
    }
  }
  return { names };
}

/**
 * Spec §B2. `changed[].hunks` are the base-side hunks of the file's diff against the map's build
 * (`map.builtFrom`), not against the merge-base: the spans are in the map build's line numbers.
 * Missing hunks for a modified mapped file mean that diff could not be made.
 *
 * A scenario the coverage map has never seen (added or split since the last nightly) always runs:
 * the map can't say what it covers, and leaving it out is the unsafe direction.
 *
 * @param {{ path: string, status: 'A'|'M'|'D', hunks?: { start: number, count: number }[] }[]} changed
 * @param {{ map: { schema?: number, builtFrom: string, scenarios: Record<string, {
 *   builtFrom: string, files: Record<string, [number, number][]> }> } | null,
 *   all: string[], scenarioPaths?: Map<string, string>, core: string[], excluded?: string[], usage?: { imports: Record<string, string[]>, mcp: string[] } }} ctx
 * @returns {{ kind: 'none'|'full'|'names', names: string[], reasons: string[] }}
 */
export function selectAffected(changed, ctx) {
  const full = (reasons) => ({ kind: 'full', names: [...ctx.all].sort(), reasons });
  const relevant = changed.filter((c) => !isE2eIrrelevant(c.path));
  const triggers = relevant.filter((c) => isFullTrigger(c.path) && !c.versionOnly);
  if (triggers.length) return full(triggers.map((c) => `${c.path}: always runs the full suite`));
  if (!relevant.length) {
    return { kind: 'none', names: [], reasons: ['only e2e-irrelevant files changed'] };
  }
  const names = new Set();
  const reasons = [];
  const unmapped = relevant.filter((change) => {
    const { path } = change;
    const owned = testSelection(change, ctx);
    if (!owned) return true;
    for (const name of owned) names.add(name);
    const what = change.versionOnly ? 'only the release version changed; selects' : 'selects its';
    reasons.push(`${path}: ${what} ${owned.length} scenario(s)`);
    return false;
  });
  if (unmapped.some(({ path }) => path.startsWith('test/e2e/'))) {
    return full(
      unmapped
        .filter(({ path }) => path.startsWith('test/e2e/'))
        .map(({ path }) => `${path}: shared test infrastructure or unknown fixture consumers`),
    );
  }
  if (!unmapped.length) return selectionWithCore(names, reasons, ctx.core);
  if (ctx.map?.schema !== MAP_SCHEMA) {
    return full(['no coverage map with function ranges yet']);
  }

  const { byFile, older, always } = spansByFile(ctx.map, new Set(ctx.all));
  const mcpFiles = new Set(ctx.usage?.mcp);
  const mcpScenarios = ctx.all.filter((name) => mcpFiles.has(scenarioPath(ctx, name)));
  for (const { path, status, hunks } of unmapped) {
    const spans = byFile.get(path);
    if (status === 'A') return full([`${path}: new, so no scenario has run its code yet`]);
    if (MCP_PATH.test(path) && mcpScenarios.length) {
      for (const name of mcpScenarios) names.add(name);
      reasons.push(`${path}: selects all ${mcpScenarios.length} discovered MCP and net consumers`);
      if (status === 'M' && !spans) continue;
    }
    if (status === 'D') {
      if (!CODE.test(path)) return full([`${path}: deleted, and it is not code a scenario ran`]);
      if (!spans) return full([`${path}: deleted, and no scenario coverage is available`]);
      const ran = [...new Set(spans.map((s) => s.scenario))];
      for (const n of ran) names.add(n);
      reasons.push(`${path}: deleted; ${ran.length} scenario(s) ran its functions`);
      continue;
    }
    if (!spans) return full([`${path}: changed, and no scenario ran any function in it`]);
    if (!hunks) return full([`${path}: no line diff against the map's build`]);
    const hit = scenariosForHunks(hunks, spans);
    if ('outside' in hit) {
      return full([
        `${path}:${hit.outside}: changed outside every function a scenario ran ` +
          '(top-level code, a function no scenario reached, or new code between functions)',
      ]);
    }
    for (const n of hit.names) names.add(n);
    reasons.push(
      hunks.length
        ? `${path}: changed lines lie in functions ${hit.names.size} scenario(s) ran`
        : `${path}: identical to the map's build`,
    );
  }
  const excluded = new Set(ctx.excluded ?? []);
  const unseen = ctx.all.filter((n) => !Object.hasOwn(ctx.map.scenarios, n) && !excluded.has(n));
  for (const n of unseen) names.add(n);
  if (unseen.length) reasons.push(`not in the coverage map yet: ${unseen.join(', ')}`);
  for (const n of older) names.add(n);
  if (older.length)
    reasons.push(`coverage from an older nightly (always run): ${older.join(', ')}`);
  for (const n of always) names.add(n);
  if (always.length) {
    reasons.push(
      `relaunches the app or opens a second window (always run): ${always.sort().join(', ')}`,
    );
  }
  return selectionWithCore(names, reasons, ctx.core);
}

function selectionWithCore(names, reasons, core) {
  for (const name of core) names.add(name);
  reasons.push(`core smoke set: ${core.join(', ')}`);
  return { kind: 'names', names: [...names].sort(), reasons };
}

const PACKAGE_FILES = /^package(-lock)?\.json$/;

/** The package files without the fields `npm run release` bumps (tools/release/release.mjs prepareRelease). */
function withoutVersion(path, json) {
  const { version: _version, ...rest } = json;
  if (path !== 'package-lock.json' || !rest.packages?.['']) return rest;
  const { version: _root, ...root } = rest.packages[''];
  return { ...rest, packages: { ...rest.packages, '': root } };
}

/**
 * Marks a package.json / package-lock.json change `versionOnly` when nothing but the release version
 * moved: that selects what the version reaches (release notes, update scenarios), not the full suite.
 */
export function markVersionOnly(changed, base, cwd = process.cwd()) {
  const from = gitIn(cwd, ['merge-base', base, 'HEAD']).trim();
  const show = (rev, path) => JSON.parse(gitIn(cwd, ['show', `${rev}:${path}`]));
  return changed.map((c) => {
    if (c.status !== 'M' || !PACKAGE_FILES.test(c.path)) return c;
    const before = withoutVersion(c.path, show(from, c.path));
    const after = withoutVersion(c.path, show('HEAD', c.path));
    return isDeepStrictEqual(before, after) ? { ...c, versionOnly: true } : c;
  });
}

/** Every diff this file parses: the output format pinned against the user's and repo's git config. */
const DIFF = [
  '-c',
  'core.quotePath=false',
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--no-renames',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];

const gitIn = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });

function hasCommit(sha, cwd) {
  try {
    gitIn(cwd, ['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Base-side hunks against the map's build, for the modified code files. A file git lists as changed
 * that the hunk parse has no entry for gets no `hunks` (→ full): an unparsed diff must never read
 * as "identical to the map's build".
 */
export function withMapBuildHunks(changed, map, cwd = process.cwd()) {
  const paths = changed.filter((c) => c.status === 'M' && CODE.test(c.path)).map((c) => c.path);
  if (!paths.length || !hasCommit(map.builtFrom, cwd)) return changed;
  const range = [map.builtFrom, 'HEAD', '--', ...paths];
  const diff = parseZeroContextDiff(gitIn(cwd, [...DIFF, '-U0', ...range]));
  const listed = new Set(
    gitIn(cwd, [...DIFF, '--name-only', ...range])
      .split('\n')
      .filter(Boolean)
      .map(unquotePath),
  );
  return changed.map((c) => {
    if (!paths.includes(c.path)) return c;
    const d = diff[c.path];
    if (d?.absent) return { ...c, status: 'A' };
    if (d) return { ...c, hunks: d.hunks };
    return listed.has(c.path) ? c : { ...c, hunks: [] };
  });
}

function main([base, mapFile, outFile]) {
  const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  const scenarioPaths = discoverScenarios('test/e2e');
  const all = [...scenarioPaths.keys()];
  const map = existsSync(mapFile) ? read(mapFile) : null;
  let r;
  if (!base) r = { kind: 'full', names: [...all].sort(), reasons: ['no diff base given'] };
  else {
    const changed = markVersionOnly(
      parseNameStatus(gitIn(process.cwd(), [...DIFF, '--name-status', `${base}...HEAD`])),
      base,
    );
    r = selectAffected(map?.schema === MAP_SCHEMA ? withMapBuildHunks(changed, map) : changed, {
      map,
      all,
      scenarioPaths,
      usage: changed.some(({ path }) => path.startsWith('test/e2e/') || MCP_PATH.test(path))
        ? scenarioUsage('test/e2e')
        : undefined,
      core: read('test/e2e/core-smoke.json'),
      excluded: Object.keys(read('test/e2e/remote-exclusions.json')),
    });
    if (map) console.log(`coverage map built from ${map.builtFrom}`);
  }
  console.log(`affected: ${r.kind}, ${r.names.length} scenario(s)`);
  for (const why of r.reasons) console.log(`  ${why}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const list = r.reasons.map((x) => `- ${x}`).join('\n');
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Affected: ${r.kind}, ${r.names.length} scenario(s)\n\n${list}\n\n`,
    );
  }
  writeFileSync(outFile, JSON.stringify(r));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
