import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogue, parseSource, sourceFiles } from './components.mjs';
import { SCREEN_STATES } from './screen-states.mjs';

const coverageDir = 'storybook/coverage';
const exemptFile = `${coverageDir}/exempt.json`;
const slash = (file) => file.replaceAll('\\', '/');

function listedIds(list) {
  return [...list.notYet, ...list.exempt.map(({ id }) => id)];
}

export function coverageProblems({ components, screens, stories, lists, baseline }) {
  const exported = components.filter((entry) => entry.exported);
  const required = new Set([...exported.map(({ id }) => id), ...screens]);
  const covered = new Set(stories.flatMap(({ covers }) => covers));
  for (const { file, id } of exported) {
    if (covered.has(`file:${file}`)) covered.add(id);
  }
  const allowed = baseline && new Set(baseline);
  const seen = new Map();
  const problems = [];
  for (const [file, list] of Object.entries(lists)) {
    for (const id of listedIds(list)) {
      if (seen.has(id)) problems.push(`${id} is listed more than once (${seen.get(id)}, ${file})`);
      else seen.set(id, file);
      if (!required.has(id)) problems.push(`${id} is listed in ${file} but does not exist`);
      if (covered.has(id)) problems.push(`${id} is listed in ${file} and has a story`);
      if (allowed && !allowed.has(id))
        problems.push(`${id} was added to ${file} after the coverage baseline`);
    }
    for (const { id, reason } of list.exempt) {
      if (!reason.trim()) problems.push(`${id} has an empty reason in ${file}`);
    }
  }
  for (const id of required) {
    if (!covered.has(id) && !seen.has(id)) problems.push(`${id} has no story`);
  }
  return problems;
}

function unwrap(node) {
  while (
    node &&
    ['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression'].includes(node.type)
  ) {
    node = node.expression;
  }
  return node;
}

function property(object, name) {
  return unwrap(
    object?.type === 'ObjectExpression'
      ? object.properties.find(
          (prop) =>
            prop.type === 'Property' &&
            !prop.computed &&
            (prop.key.name ?? prop.key.value) === name,
        )?.value
      : undefined,
  );
}

function* calls(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) yield* calls(child);
    return;
  }
  if (typeof node.type !== 'string') return;
  if (node.type === 'CallExpression') yield node;
  for (const child of Object.values(node)) yield* calls(child);
}

export function storyCovers(source, file) {
  const path = slash(file);
  const { body } = parseSource(source, path);
  const imports = new Map();
  const variables = new Map();
  let defaultExport;
  for (const node of body) {
    if (node.type === 'ExportDefaultDeclaration') defaultExport = unwrap(node.declaration);
    if (node.type === 'VariableDeclaration') {
      for (const { id, init } of node.declarations) variables.set(id.name, unwrap(init));
    }
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type') continue;
    const from = node.source.value;
    if (!from.startsWith('.')) continue;
    for (const spec of node.specifiers) {
      if (spec.importKind !== 'type') {
        imports.set(spec.local.name, {
          file: posix.join(posix.dirname(path), from),
          name: spec.imported?.name ?? spec.local.name,
        });
      }
    }
  }

  const covers = new Set();
  const meta =
    defaultExport?.type === 'Identifier' ? variables.get(defaultExport.name) : defaultExport;
  const component = property(meta, 'component');
  const imported = imports.get(component?.name);
  if (imported?.file.startsWith('webview/')) {
    covers.add(`${imported.file.replace(/(?:\.tsx?|\.js)?$/, '.tsx')}#${imported.name}`);
  }

  const coversFile = property(property(meta, 'parameters'), 'coversFile');
  if (coversFile?.type === 'Literal' && typeof coversFile.value === 'string') {
    covers.add(`file:${slash(coversFile.value)}`);
  }

  for (const call of calls(body)) {
    const target = imports.get(call.callee.name);
    if (target?.name !== 'screenStory' || !/\/screen-story(?:\.[jt]s)?$/.test(target.file))
      continue;
    const state = call.arguments[0];
    if (state?.type !== 'Literal' || typeof state.value !== 'string') {
      throw new Error(`${path}: screenStory requires a literal state id`);
    }
    covers.add(`screen:${state.value}`);
  }
  return [...covers];
}

function git(root, ...args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function listsAt(root, commit) {
  return git(root, 'ls-tree', '-r', '--name-only', commit, '--', coverageDir)
    .split('\n')
    .filter((file) => file.endsWith('.json'));
}

export function coverageBaseline(root) {
  let commit;
  try {
    commit = git(root, 'merge-base', 'HEAD', 'origin/main');
  } catch {
    throw new Error(
      'No merge base with origin/main. Run git fetch origin main and use a full clone.',
    );
  }
  let files = listsAt(root, commit);
  if (!files.length) {
    [commit] = git(
      root,
      'log',
      '--reverse',
      '--format=%H',
      '--diff-filter=A',
      'HEAD',
      '--',
      exemptFile,
    ).split('\n');
    if (!commit) {
      if (git(root, 'rev-parse', '--is-shallow-repository') === 'true') {
        throw new Error('The coverage seed requires full history. Run git fetch --unshallow.');
      }
      return { commit: null, ids: null };
    }
    files = listsAt(root, commit);
  }
  return {
    commit,
    ids: files.flatMap((file) => listedIds(JSON.parse(git(root, 'show', `${commit}:${file}`)))),
  };
}

function main() {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const components = catalogue(root);
  const stories = sourceFiles(join(root, 'storybook', 'stories'), '.stories.tsx')
    .sort()
    .map((path) => {
      const file = slash(relative(root, path));
      return { file, covers: storyCovers(readFileSync(path, 'utf8'), file) };
    });
  const lists = Object.fromEntries(
    readdirSync(join(root, coverageDir))
      .filter((file) => file.endsWith('.json'))
      .sort()
      .map((file) => [
        basename(file),
        JSON.parse(readFileSync(join(root, coverageDir, file), 'utf8')),
      ]),
  );
  const baseline = coverageBaseline(root);
  console.log(
    baseline.commit
      ? `Story coverage baseline: ${baseline.commit}`
      : 'Story coverage baseline: waiting for seed commit',
  );
  const problems = coverageProblems({
    components,
    stories,
    lists,
    baseline: baseline.ids,
    screens: SCREEN_STATES.map((state) => `screen:${state}`),
  });
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exitCode = 1;
  else console.log('Story coverage passed');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
