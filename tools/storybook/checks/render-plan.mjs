/**
 * Which stories a render visits. render.mjs uses it directly; CI runs it once, so every runner
 * renders a share of one decision:
 *
 *   node tools/storybook/checks/render-plan.mjs --all | --base <commit> | --only <files…> --out plan.json
 *   node tools/storybook/checks/render-plan.mjs --merge <reports dir> --plan plan.json
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULT_THEME, THEMES } from '../../../packages/workspace/themes/registry.ts';
import { markVersionOnly, parseNameStatus } from '../../../test/e2e/ci/ci-affected.mjs';
import {
  everyStoryReason,
  indexedStoryIds,
  storiesToVisit,
  unseenPrivateComponents,
} from './render-judge.mjs';

const site = fileURLToPath(new URL('../out/site', import.meta.url));
const repo = fileURLToPath(new URL('../../../', import.meta.url));
export const themes = [
  DEFAULT_THEME,
  ...THEMES.map(({ id }) => id).filter((id) => id !== DEFAULT_THEME),
];
export const renderOptions = {
  all: { type: 'boolean' },
  base: { type: 'string' },
  only: { type: 'string', multiple: true },
};

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const label = ({ id, theme }) => `${id} [${theme}]`;

/**
 * Null when `base` isn't an ancestor: a diff against it would miss what only its side changed.
 * A release bump edits only version fields, and no story or build step reads them.
 */
export function changedSince(base, cwd = repo) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  const diff = (...args) =>
    git('-c', 'core.quotePath=false', 'diff', '--no-renames', ...args, '--');
  try {
    git('merge-base', '--is-ancestor', base, 'HEAD');
  } catch {
    return null;
  }
  // The version comparison reads HEAD, so it can't vouch for an edit that isn't committed.
  const uncommitted = new Set(parseNameStatus(diff('--name-status', 'HEAD')).map((c) => c.path));
  return markVersionOnly(parseNameStatus(diff('--name-status', base)), base, cwd)
    .filter((change) => !change.versionOnly || uncommitted.has(change.path))
    .map((change) => change.path);
}

/** @returns {Promise<{ base: string | null, ids: string[], privateIds: string[] }>} */
export async function planRender(values, positionals = []) {
  const modes = [values.all, values.base, values.only].filter(Boolean);
  if (modes.length !== 1 || (positionals.length && !values.only)) {
    throw new Error('Choose one of --all, --base <commit> or --only <story files…>');
  }
  if (values.only && !values.only.length && !positionals.length) {
    throw new Error('--only needs at least one story file');
  }
  const { stories, preview, build } = readJson(resolve(site, 'story-modules.json'));
  const { entries } = readJson(resolve(site, 'index.json'));
  let { all } = values;
  let files;
  if (values.only) {
    files = [...values.only, ...positionals].map((file) => file.replace(/^\.\//, ''));
    for (const file of files) {
      if (!Object.hasOwn(stories, file)) throw new Error(`Unknown story file: ${file}`);
    }
  } else {
    const changed = values.base ? changedSince(values.base) : [];
    if (!changed) {
      console.log(`Every story: ${values.base} is not an ancestor of HEAD`);
      all = true;
    } else if (!all) {
      const reason = everyStoryReason({ stories, preview, build, changed });
      if (reason) console.log(`Every story: ${reason}`);
    }
    files = storiesToVisit({ stories, preview, build, changed: changed ?? [], all });
  }
  const ids = indexedStoryIds(entries, Object.keys(stories), files, all);
  const base = all ? 'all' : (values.base ?? null);
  sceneShaderStory(ids, base);
  // The catalogue is built with the site so the render runner needs no parser.
  const privateIds = all ? readJson(resolve(site, 'private-components.json')) : [];
  return {
    base,
    ids,
    privateIds,
  };
}

const VISITS_PER_SHARD = 360;
// GitHub runs 20 jobs of this account at once, and the other checks need their share.
const MAX_SHARDS = 6;

export function shardCount(stories) {
  return Math.min(MAX_SHARDS, Math.ceil((stories * themes.length) / VISITS_PER_SHARD));
}

/** One matrix entry per runner, each a different `shardJobs` share. */
export const shardNames = (count) =>
  Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);

function sceneShaderStory(ids, base) {
  const story = ids.find((id) => id.startsWith('surfaces-theme-scene--'));
  if (base === 'all' && !story)
    throw new Error(
      'A full Storybook render needs at least one theme scene story for the shader check',
    );
  return story;
}

export function renderJobs(ids, base = null) {
  const scene = sceneShaderStory(ids, base);
  const jobs = themes.flatMap((theme) => ids.map((id) => ({ id, theme })));
  const sceneJob = jobs.find(({ id, theme }) => id === scene && theme === DEFAULT_THEME);
  if (sceneJob) sceneJob.checkSceneShaders = true;
  return jobs;
}

export function shardJobs(jobs, shard) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  const [index, total] = match ? [Number(match[1]), Number(match[2])] : [1, 0];
  if (index > total) throw new Error(`Expected a shard such as 1/4, got ${shard}`);
  return jobs.filter((_, at) => at % total === index - 1);
}

/** Problems only the whole render can show: a visit no runner made, or a component no story drew. */
export function mergeProblems(plan, reports) {
  const visited = new Set(reports.flatMap((report) => report.visited));
  const jobs = renderJobs(plan.ids, plan.base);
  const missing = jobs.map(label).filter((visit) => !visited.has(visit));
  const missingShaders =
    jobs.some(({ checkSceneShaders }) => checkSceneShaders) &&
    !reports.some(({ sceneShadersChecked }) => sceneShadersChecked === true);
  const unseen = unseenPrivateComponents(
    plan.privateIds.map((id) => ({ id, exported: false })),
    reports.map((report) => report.renderedComponentIds),
  );
  return [
    ...missing.map((visit) => `${visit} was planned but never visited`),
    ...(missingShaders ? ['The planned theme scene shader check was not run'] : []),
    ...unseen.map((id) => `Private component never rendered: ${id}`),
  ];
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      ...renderOptions,
      out: { type: 'string' },
      merge: { type: 'string' },
      plan: { type: 'string' },
    },
    allowPositionals: true,
  });
  if (values.merge && values.plan) {
    const reports = readdirSync(values.merge, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => readJson(join(values.merge, name)));
    const problems = mergeProblems(readJson(values.plan), reports);
    for (const problem of problems) console.error(problem);
    if (problems.length) process.exitCode = 1;
    else console.log(`Every planned story was rendered, across ${reports.length} runner(s)`);
    return;
  }
  if (!values.out) throw new Error('Expected --out <file>, or --merge <dir> --plan <file>');
  const plan = await planRender(values, positionals);
  writeFileSync(values.out, JSON.stringify(plan));
  const shards = shardCount(plan.ids.length);
  console.log(`${plan.ids.length} stories in ${themes.length} themes, on ${shards} runner(s)`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `shards=${JSON.stringify(shardNames(shards))}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
