import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogue, isTestSource, parseSource, sourceFiles } from './components.mjs';
import { SCREEN_STATES } from './screen-states.mjs';

const coverageDir = 'tools/storybook/coverage';
const coverageDirs = ['storybook/coverage', coverageDir];
// Screen states the owner had removed; unlike the other files it lists nothing still to cover.
const retiredFile = 'retired.json';
const storyDirs = ['storybook/stories', 'tools/storybook/stories'];
const rendererDir = 'packages/client';
// Git only reports a rename when both its historical and current paths are in the pathspec.
const previousRenderers = ['webview', 'apps/desktop/renderer'];
const slash = (file) => file.replaceAll('\\', '/');

function listedIds(list) {
  return [...list.notYet, ...list.exempt.map(({ id }) => id)];
}

export function coverageProblems({
  components,
  screens,
  stories,
  lists,
  baseline,
  baselineScreens,
  historicalCoverage = [],
  retired = [],
}) {
  const exported = components.filter((entry) => entry.exported);
  const required = new Set([...exported.map(({ id }) => id), ...screens]);
  const covered = new Set(stories.flatMap(({ covers }) => covers));
  const historical = new Set(historicalCoverage);
  for (const { file, id } of exported) {
    if (covered.has(`file:${file}`)) covered.add(id);
    if (historical.has(`file:${file}`)) historical.add(id);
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
      else if (!covered.has(id) && historical.has(id))
        problems.push(`${id} is listed in ${file} but had a story earlier`);
    }
    for (const { id, reason } of list.exempt) {
      if (!reason.trim()) problems.push(`${id} has an empty reason in ${file}`);
    }
  }
  const currentScreens = new Set(screens);
  const retiredIds = new Set();
  for (const { id, reason } of retired) {
    retiredIds.add(id);
    if (!reason?.trim()) problems.push(`${id} has an empty reason in ${retiredFile}`);
    if (currentScreens.has(id)) problems.push(`${id} is listed in ${retiredFile} but still exists`);
  }
  for (const id of baselineScreens ?? []) {
    if (!currentScreens.has(id) && !retiredIds.has(id))
      problems.push(`${id} was removed after the coverage baseline`);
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

function matchesName(pattern, name) {
  if (pattern?.type === 'ArrayExpression')
    return pattern.elements.some((entry) => entry?.value === name);
  if (pattern?.type === 'Literal' && pattern.regex)
    return new RegExp(pattern.regex.pattern, pattern.regex.flags).test(name);
  return false;
}

const storyExpressions = new Set([
  'ObjectExpression',
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
  'CallExpression',
]);

function returnsNull(node) {
  if (!node) return false;
  if (node.type === 'Literal') return node.value === null;
  if (node.type === 'BlockStatement') {
    const statements = node.body.filter((statement) => statement.type !== 'EmptyStatement');
    return (
      statements.length === 1 &&
      statements[0].type === 'ReturnStatement' &&
      returnsNull(unwrap(statements[0].argument))
    );
  }
  return false;
}

function hiddenFromDev(node) {
  return matchesName(property(node, 'tags'), '!dev');
}

export function storyCovers(source, file) {
  return readStoryCoverage(source, file);
}

function readStoryCoverage(source, file, historical = false) {
  const path = slash(file);
  const { body } = parseSource(source, path);
  const imports = new Map();
  const variables = new Map();
  const exports = new Map();
  let defaultExport;
  for (const node of body) {
    if (node.type === 'ExportDefaultDeclaration') defaultExport = unwrap(node.declaration);
    const exported = node.type === 'ExportNamedDeclaration' && node.exportKind !== 'type';
    const declaration = exported ? node.declaration : node;
    if (declaration?.type === 'VariableDeclaration') {
      for (const { id, init } of declaration.declarations) {
        if (id.type !== 'Identifier') continue;
        variables.set(id.name, unwrap(init));
        if (exported) exports.set(id.name, id.name);
      }
    }
    if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
      variables.set(declaration.id.name, declaration);
      if (exported) exports.set(declaration.id.name, declaration.id.name);
    }
    if (exported && !node.source) {
      for (const spec of node.specifiers) {
        if (spec.exportKind === 'type') continue;
        const name = spec.exported.name ?? spec.exported.value;
        if (name === 'default')
          throw new Error(`${path}: use export default for the story meta so coverage can read it`);
        exports.set(name, spec.local.name);
      }
    }
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type') continue;
    const from = node.source.value;
    if (!from.startsWith('.') || isTestSource(from) || from.endsWith('.test')) continue;
    for (const spec of node.specifiers) {
      if (spec.importKind !== 'type') {
        const name = spec.type === 'ImportDefaultSpecifier' ? 'default' : spec.imported?.name;
        imports.set(spec.local.name, {
          file: posix.join(posix.dirname(path), from),
          name,
        });
      }
    }
  }

  const resolveBinding = (node) => {
    const seen = new Set();
    while (node?.type === 'Identifier' && !seen.has(node.name)) {
      seen.add(node.name);
      node = variables.get(node.name);
    }
    return node;
  };
  const meta = resolveBinding(defaultExport);
  if (
    meta?.type === 'ObjectExpression' &&
    meta.properties.some((prop) => prop.type === 'SpreadElement')
  ) {
    throw new Error(
      `${path}: spread meta cannot prove which component or parameters the story uses`,
    );
  }
  const includes = property(meta, 'includeStories');
  const excludes = property(meta, 'excludeStories');
  const stories = [...exports].flatMap(([name, local]) => {
    const node = resolveBinding(variables.get(local));
    return storyExpressions.has(node?.type) &&
      !name.startsWith('__') &&
      (!includes || matchesName(includes, name)) &&
      !matchesName(excludes, name)
      ? [node]
      : [];
  });

  const covers = new Set();
  if (!stories.length || meta?.type !== 'ObjectExpression') return [];
  for (const node of stories) {
    if (hiddenFromDev(meta) || hiddenFromDev(node)) {
      throw new Error(`${path}: !dev hides the story from the coverage surface`);
    }
    const render = resolveBinding(property(node, 'render') ?? property(meta, 'render')) ?? node;
    if (returnsNull(unwrap(render.body))) {
      throw new Error(`${path}: a render that returns null cannot cover a component or screen`);
    }
  }
  const component = property(meta, 'component');
  const owner = imports.get(
    component?.type === 'MemberExpression' ? component.object.name : component?.name,
  );
  if (owner && !owner.name) {
    throw new Error(
      `${path}: namespace component imports cannot prove coverage; use a named or default import`,
    );
  }
  const imported = imports.get(component?.name);
  if (
    imported &&
    (imported.file.startsWith(`${rendererDir}/`) ||
      imported.file.startsWith('packages/ui/') ||
      (historical && previousRenderers.some((dir) => imported.file.startsWith(`${dir}/`)))) &&
    imported.name
  ) {
    covers.add(`${imported.file.replace(/(?:\.tsx?|\.js)?$/, '.tsx')}#${imported.name}`);
  }

  const coversFile = property(property(meta, 'parameters'), 'coversFile');
  if (coversFile) {
    const iconFile = `${rendererDir}/icons.tsx`;
    const target = coversFile.value;
    if (
      coversFile.type !== 'Literal' ||
      (target !== iconFile &&
        !(historical && previousRenderers.some((dir) => target === `${dir}/icons.tsx`)))
    ) {
      throw new Error(`${path}: coversFile is reserved for packages/client/icons.tsx`);
    }
    if (
      !component &&
      !property(meta, 'render') &&
      !stories.some(
        (node) =>
          property(node, 'render') ||
          ['ArrowFunctionExpression', 'FunctionDeclaration', 'FunctionExpression'].includes(
            node.type,
          ),
      )
    ) {
      throw new Error(`${path}: the icon gallery requires a render to use coversFile`);
    }
    covers.add(`file:${target}`);
  }

  for (const node of stories) {
    const candidates =
      node.type === 'ObjectExpression'
        ? node.properties
            .filter((prop) => prop.type === 'SpreadElement')
            .map((prop) => resolveBinding(unwrap(prop.argument)))
        : [node];
    for (const call of candidates) {
      if (call?.type !== 'CallExpression') continue;
      if (
        call.callee.type === 'MemberExpression' &&
        call.callee.property.name === 'screenStory' &&
        imports.has(call.callee.object.name) &&
        !imports.get(call.callee.object.name).name
      ) {
        throw new Error(
          `${path}: namespace screenStory imports cannot prove coverage; use a named import`,
        );
      }
      const target = imports.get(call.callee.name);
      if (target?.name !== 'screenStory' || !/\/screen-story(?:\.[jt]s)?$/.test(target.file))
        continue;
      const state = call.arguments[0];
      if (state?.type !== 'Literal' || typeof state.value !== 'string') {
        throw new Error(`${path}: screenStory requires a literal state id`);
      }
      covers.add(`screen:${state.value}`);
    }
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
  return git(root, 'ls-tree', '-r', '--name-only', commit, '--', ...coverageDirs)
    .split('\n')
    .filter((file) => file.endsWith('.json') && basename(file) !== retiredFile);
}

function baselineScreensAt(root, commit) {
  const file = ['tools/storybook', 'storybook']
    .map((dir) => `${dir}/checks/screen-states.mjs`)
    .find((path) => git(root, 'ls-tree', '--name-only', commit, '--', path));
  if (!file) return null;
  const code = git(root, 'show', `${commit}:${file}`);
  for (const item of parseSource(code, file).body) {
    const declarations = item.declaration?.declarations ?? [];
    const entry = declarations.find(({ id }) => id.name === 'SCREEN_STATES');
    if (entry?.init?.type === 'ArrayExpression') {
      return entry.init.elements.map((element) => {
        if (element?.type !== 'Literal' || typeof element.value !== 'string') {
          throw new Error(`Non-literal SCREEN_STATES entry at ${commit}`);
        }
        // The Skills installer and the removed themes: their slot now covers Settings navigation
        // and picking a colour.
        if (
          element.value === 'settings-skills/populated' ||
          element.value === 'settings-appearance/neon'
        ) {
          return 'screen:settings-appearance/colour';
        }
        return `screen:${element.value}`;
      });
    }
  }
  throw new Error(`Cannot read SCREEN_STATES at ${commit}`);
}

function historicalStories(root, anchor, baseline, head) {
  const commits = new Set([
    anchor,
    baseline,
    ...git(
      root,
      'log',
      '--full-history',
      '--format=%H',
      `${anchor}..${head}`,
      '--',
      ...storyDirs,
    ).split('\n'),
  ]);
  commits.delete('');
  commits.delete(head);
  const parsed = new Map();
  const covers = new Set();
  for (const commit of commits) {
    const currentId = historicalComponentIds(root, commit);
    for (const row of git(root, 'ls-tree', '-r', commit, '--', ...storyDirs).split('\n')) {
      const [metadata, file] = row.split('\t');
      if (!file?.endsWith('.stories.tsx')) continue;
      if (!parsed.has(row)) {
        const sha = metadata.split(' ')[2];
        try {
          parsed.set(row, readStoryCoverage(git(root, 'show', sha), file, true));
        } catch (error) {
          parsed.set(row, []);
          console.warn(
            `Skipping historical story ${file} at ${sha}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      for (const id of parsed.get(row)) covers.add(currentId(id));
    }
  }
  return [...covers];
}

function historicalComponentIds(root, commit) {
  // Git compares the file at its historical path with the working tree. A shared basename
  // alone cannot transfer coverage or an exemption to a different component.
  const changes = git(
    root,
    'diff',
    '--name-status',
    '-z',
    '--find-renames',
    '-l0',
    '--diff-filter=R',
    commit,
    '--',
    ...previousRenderers,
    rendererDir,
    'packages/ui',
  ).split('\0');
  const renames = new Map();
  for (let index = 0; index + 2 < changes.length; index += 3) {
    renames.set(changes[index + 1], changes[index + 2]);
  }
  return (id) => {
    const match =
      /^(file:)?((?:webview|apps\/desktop\/renderer|packages\/client|packages\/ui)\/[^#]+\.tsx)(#.*)?$/.exec(
        id,
      );
    if (!match) return id;
    const [, prefix = '', file, suffix = ''] = match;
    const current = renames.get(file) ?? file;
    return `${prefix}${current}${suffix}`;
  };
}

export function coverageBaseline(root) {
  if (git(root, 'rev-parse', '--is-shallow-repository') === 'true') {
    throw new Error('The coverage baseline requires full history. Run git fetch --unshallow.');
  }
  const head = git(root, 'rev-parse', 'HEAD');
  let commit;
  try {
    commit = git(root, 'merge-base', head, 'origin/main');
  } catch {
    throw new Error(
      'No merge base with origin/main. Run git fetch origin main and use a full clone.',
    );
  }
  if (commit === head) {
    [commit] = git(root, 'show', '-s', '--format=%P', head).split(' ');
  }

  const [seed] = git(
    root,
    'log',
    '--reverse',
    '--format=%H',
    '--diff-filter=A',
    head,
    '--',
    ...coverageDirs.map((dir) => `${dir}/exempt.json`),
  ).split('\n');
  let files = commit ? listsAt(root, commit) : [];
  if (!files.length) {
    if (!seed) return { commit: null, ids: null, screens: null, historicalCoverage: [] };
    commit = seed;
    files = listsAt(root, commit);
  }
  const currentId = historicalComponentIds(root, commit);
  return {
    commit,
    ids: files
      .flatMap((file) => listedIds(JSON.parse(git(root, 'show', `${commit}:${file}`))))
      .map(currentId),
    screens: baselineScreensAt(root, commit),
    historicalCoverage: historicalStories(root, seed || commit, commit, head),
  };
}

export function main(root = fileURLToPath(new URL('../../..', import.meta.url))) {
  const inputProblems = [];
  const components = catalogue(root, (problem) => inputProblems.push(problem));
  const stories = sourceFiles(join(root, 'tools/storybook', 'stories'), '.stories.tsx')
    .sort()
    .flatMap((path) => {
      const file = slash(relative(root, path));
      try {
        return [{ file, covers: storyCovers(readFileSync(path, 'utf8'), file) }];
      } catch (error) {
        inputProblems.push(error instanceof Error ? error.message : String(error));
        return [];
      }
    });
  const lists = Object.fromEntries(
    readdirSync(join(root, coverageDir))
      .filter((file) => file.endsWith('.json') && file !== retiredFile)
      .sort()
      .map((file) => [
        basename(file),
        JSON.parse(readFileSync(join(root, coverageDir, file), 'utf8')),
      ]),
  );
  const retiredPath = join(root, coverageDir, retiredFile);
  const retired = existsSync(retiredPath) ? JSON.parse(readFileSync(retiredPath, 'utf8')) : [];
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
    baselineScreens: baseline.screens,
    historicalCoverage: baseline.historicalCoverage,
    retired,
    screens: SCREEN_STATES.map((state) => `screen:${state}`),
  });
  for (const problem of [...inputProblems, ...problems]) console.error(problem);
  if (inputProblems.length || problems.length) process.exitCode = 1;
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
