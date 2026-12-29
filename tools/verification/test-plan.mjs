import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isE2eIrrelevant } from '../../test/e2e/ci/ci-affected.mjs';
import { releaseInventory } from '../../test/e2e/ci/ci-full-proof.mjs';
import { selectJobs } from './ci-jobs.mjs';
import { isNetworkInput, selectImpact } from './test-impact.mjs';

const help = `npm test -- (--focus <file|folder|feature> | --changed [--base <ref>] | --all)
  --plan [--json]   Preview without starting tests or remote jobs
  --local           Run local lanes only, report partial coverage
  --remote          Also run the hosted matrix for a clean, pushed branch
  --two-machines    Use the provisioned isolated cloud and guest
  --baseline <dir>  Check version skew with a trusted previous build
Without explicit authorization remote lanes remain incomplete (exit 2).`;

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
const paths = (...args) =>
  git(...args)
    .split('\0')
    .filter(Boolean);
const unique = (items) => [...new Set(items)].sort();
const suites = (file) => /^(apps|packages|test|tools)\/.*\.test\.tsx?$/.test(file);
const stories = (file) => /\.stories\.[jt]sx?$/.test(file);
const platforms = ['windows', 'macos', 'linux'];
const trusted = ['two-machines', 'compatibility'];

function focusFiles(input, tracked) {
  const name = relative(process.cwd(), resolve(input)).replaceAll('\\', '/');
  if (!name || name.startsWith('../') || name === '..') throw Error('Invalid focus path');
  if (tracked.includes(name)) return [name];
  if (name.endsWith('.ts') && tracked.includes(`${name}x`)) return [`${name}x`];
  let prefix = `${name}/`;
  if (!name.includes('/') && !tracked.some((file) => file.startsWith(prefix))) {
    const matches = unique(
      tracked.flatMap((file) => {
        const dirs = file.split('/').slice(0, -1);
        return dirs.flatMap((dir, index) =>
          dir === name ? [`${dirs.slice(0, index + 1).join('/')}/`] : [],
        );
      }),
    );
    if (matches.length !== 1) throw Error(`Use an unambiguous focus path. ${matches.join(', ')}`);
    prefix = matches[0];
  }
  const files = tracked.filter((file) => file.startsWith(prefix));
  if (!files.length) throw Error(`Unknown focus path ${name}`);
  return files;
}

function scope(opts) {
  const modes = ['focus', 'changed', 'all'].filter((k) => opts[k] !== undefined);
  if (modes.length !== 1 || (opts.base !== undefined && !opts.changed))
    throw Error('Choose one scope. --base requires --changed.');
  if (opts.json && !opts.plan) throw Error('--json requires --plan');
  if (opts.local && (opts.remote || opts['two-machines'] || opts.baseline))
    throw Error('Local scope cannot include remote or trusted lanes');
  const mode = modes[0];
  const head = git('rev-parse', 'HEAD').trim();
  const tree = git('rev-parse', 'HEAD^{tree}').trim();
  const dirty = unique([
    ...paths('diff', '--no-renames', '--name-only', '-z', 'HEAD', '--'),
    ...paths('ls-files', '-z', '--others', '--exclude-standard'),
  ]);
  const tracked = unique(
    paths('ls-files', '-z', '--cached', '--others', '--exclude-standard'),
  ).filter((file) => existsSync(file));
  let base = null,
    files = [],
    reason = '';
  if (opts.remote && dirty.length) throw Error('Remote scope requires a clean checkout');
  if (opts.changed) {
    const ref = opts.base ?? 'origin/main';
    if (!ref || ref.startsWith('-')) throw Error('Invalid base');
    try {
      const sha = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
      base = git('merge-base', head, sha).trim();
      files = unique([
        ...paths('diff', '--no-renames', '--name-only', '-z', base, head, '--'),
        ...dirty,
      ]);
    } catch {
      reason = 'Unresolved merge base or unreadable diff. Run all checks.';
    }
  } else if (mode === 'focus') files = focusFiles(opts.focus, tracked);
  else reason = 'All checks explicitly requested.';
  let impact;
  if (!reason && files.length)
    impact = selectImpact({
      files,
      tracked,
      focus: mode === 'focus',
      base,
    });
  const full = Boolean(reason || impact?.full);
  const selected = full ? tracked.filter(suites) : (impact?.suites ?? []);
  const storyFiles = full ? tracked.filter(stories) : (impact?.stories ?? []);
  const reasons = reason ? [reason] : (impact?.reasons ?? ['No changed files.']);
  const lanes = [],
    remote = [];
  const product = files.filter((file) => !suites(file) && !stories(file));
  const docs = product.filter(
    (file) =>
      /^(docs\/.*|README|CLAUDE|AGENTS|CHANGELOG)\.md$/i.test(file) && tracked.includes(file),
  );
  const network = full || product.some(isNetworkInput);
  const nativeFiles = product.filter(
    (file) =>
      !isE2eIrrelevant(file) &&
      /^(apps|packages|test\/e2e)\//.test(file) &&
      !/^(packages\/client\/icons\.tsx|packages\/ui\/|apps\/(cloud|web)\/)/.test(file),
  );
  const native = full || nativeFiles.length > 0;
  const scenarios =
    !full && native && nativeFiles.every((file) => file.startsWith('apps/engine/sessions/'))
      ? ['cwd']
      : [];
  if (scenarios.some((name) => releaseInventory().get(name) !== 'run'))
    throw Error('Session smoke must be eligible on hosted Windows');
  if (full) lanes.push('verify');
  else {
    if (docs.length) lanes.push('links');
    if (opts.changed && product.some((file) => !docs.includes(file)))
      lanes.push('boundaries', 'typecheck');
    if (product.some((file) => file.startsWith('apps/desktop/tray/'))) lanes.push('tray');
    if (selected.length) lanes.push('vitest');
  }
  if (storyFiles.length || full) lanes.push('stories');
  if (network) lanes.push('network');
  if (scenarios.length) remote.push('windows');
  else if (native) remote.push(...platforms);
  if (network) remote.push(...trusted);
  if (mode === 'focus' && !selected.length && !storyFiles.length && !lanes.length && !remote.length)
    throw Error('No tests for focus target');
  if (
    !full &&
    files.length &&
    !selected.length &&
    !storyFiles.length &&
    !docs.length &&
    !native &&
    !network
  )
    throw Error('Unmapped test scope');
  reasons.push(
    native ? 'Native coverage requires hosted runners.' : 'No native runtime changes selected.',
    network
      ? 'Network boundary requires same-host and trusted proofs.'
      : 'No network boundary selected.',
  );
  return {
    mode,
    scenarios,
    target: opts.focus,
    head,
    tree,
    dirty,
    base,
    files,
    full,
    ...selectJobs(files, Boolean(reason || impact?.platformFull)),
    suites: selected,
    stories: storyFiles,
    reasons,
    lanes,
    remote,
    docs,
  };
}

function checkLinks(files) {
  for (const file of files) {
    for (const [, url] of readFileSync(file, 'utf8').matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z]+:|#|\/)/i.test(url)) continue;
      const target = decodeURIComponent(url.split(/[?#]/)[0]);
      if (!existsSync(resolve(dirname(file), target)))
        throw Error(`Broken link in ${file} to ${target}`);
    }
  }
}

function summary(plan) {
  console.log(
    [
      plan.mode,
      plan.full ? 'full' : 'partial',
      `${plan.suites.length} suites`,
      `${plan.stories.length} story files`,
    ].join(' · '),
  );
  console.log(
    'Local',
    plan.lanes.join(', ') || 'none',
    '| Remote',
    plan.remote.join(', ') || 'none',
  );
  if (plan.scenarios.length) console.log('Windows scenarios', plan.scenarios.join(', '));
  for (const reason of plan.reasons) console.log('-', reason);
}

function shadow(plan, path) {
  const results = JSON.parse(readFileSync(path, 'utf8')).testResults;
  const actual = new Set(results.map((r) => relative(process.cwd(), r.name).replaceAll('\\', '/')));
  const failures = results
    .filter((r) => r.status === 'failed')
    .map((r) => relative(process.cwd(), r.name).replaceAll('\\', '/'));
  const planned = new Set(plan.suites);
  const misses = failures.filter((file) => !planned.has(file));
  const missing = plan.suites.filter((file) => !actual.has(file));
  console.log(
    JSON.stringify({ observed: actual.size, planned: planned.size, failures, misses, missing }),
  );
  if (!actual.size || misses.length || missing.length)
    throw Error('Shadow discrepancy. Retain broad checks and add a regression.');
}

async function main() {
  const options = Object.fromEntries(
    ['changed', 'all', 'plan', 'json', 'local', 'remote', 'two-machines', 'help'].map((key) => [
      key,
      { type: 'boolean' },
    ]),
  );
  for (const key of ['focus', 'base', 'baseline', 'shadow']) options[key] = { type: 'string' };
  const { values: opts } = parseArgs({ options });
  if (opts.help) {
    console.log(help);
    return;
  }
  const plan = scope(opts);
  if (opts.json) {
    console.log(JSON.stringify(plan));
    return;
  }
  summary(plan);
  if (opts.shadow) {
    shadow(plan, opts.shadow);
    return;
  }
  if (opts.plan) {
    if (!plan.full) for (const file of [...plan.suites, ...plan.stories]) console.log(' ', file);
    return;
  }
  if (!plan.lanes.length && !plan.remote.length) {
    console.log('Nothing to run. No proof recorded.');
    return;
  }
  const root = '.autoloop/test-runs';
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(root, 'run-'));
  const record = {
    plan,
    node: process.version,
    platform: process.platform,
    started: new Date(),
    passed: [],
    status: 'running',
  };
  const save = () => writeFileSync(join(dir, 'receipt.json'), JSON.stringify(record, null, 2));
  console.log('Receipt', dir);
  save();
  try {
    const { execute } = await import('./test-runner.mjs');
    const pending = await execute({ plan, opts, dir, record, save, checkLinks });
    record.pending = pending;
    record.status = pending.length ? 'incomplete' : plan.full ? 'passed' : 'partial';
    if (pending.length) {
      console.log('Outstanding', pending.join(', '));
      if (!opts.local) process.exitCode = 2;
    }
    console.log('Result', record.status);
  } catch (error) {
    record.status = 'failed';
    throw error;
  } finally {
    record.finished = new Date();
    save();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
