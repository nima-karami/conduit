import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSync, Visitor } from 'oxc-parser';
import { ResolverFactory } from 'oxc-resolver';

const workspace = (file) => file.match(/^(?:apps|packages)\/[^/]+/)?.[0] ?? file.split('/')[0];
const browser = /^(apps\/web|packages\/(client|ui|protocol))\//;
const browserDependencies = new Map([
  [
    'packages/client',
    new Set(['packages/protocol', 'packages/ui', 'packages/assets', 'packages/workspace']),
  ],
  ['apps/web', new Set(['packages/client', 'packages/protocol', 'packages/ui', 'packages/assets'])],
]);
const privileged = /^(packages\/(node-support|runtime))\//;
const project = /^(apps|packages|test|tools)\//;
const normalize = (path) => relative(process.cwd(), path).replaceAll('\\', '/');
const resolver = new ResolverFactory({
  extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css'],
  extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  tsconfig: 'auto',
  conditionNames: ['import', 'node', 'default'],
});

export function resolveImport(from, name) {
  const path = isBuiltin(name) ? null : resolver.sync(resolve(dirname(from)), name).path;
  return path ? normalize(path) : null;
}

export function imports(
  file,
  text,
  runtimeOnly = false,
  { onLiteral, allowComputed = false } = {},
) {
  const parsed = parseSync(file, text);
  if (parsed.errors.length) throw Error(file + ': ' + parsed.errors[0].message);
  const names = new Set();
  const add = (node) => {
    if (typeof node?.value === 'string') names.add(node.value);
    else if (!allowComputed) throw Error(file + ': computed module load needs review');
  };
  new Visitor({
    ...(onLiteral ? { Literal: (n) => typeof n.value === 'string' && onLiteral(n.value) } : {}),
    ImportDeclaration: (n) => {
      if (
        !runtimeOnly ||
        (n.importKind !== 'type' &&
          (!n.specifiers.length || n.specifiers.some((s) => s.importKind !== 'type')))
      )
        add(n.source);
    },
    ExportAllDeclaration: (n) => {
      if (!runtimeOnly || n.exportKind !== 'type') add(n.source);
    },
    ExportNamedDeclaration: (n) => {
      if (n.source && (!runtimeOnly || n.exportKind !== 'type')) add(n.source);
    },
    TSImportType: (n) => {
      if (!runtimeOnly) add(n.source);
    },
    TSExternalModuleReference: (n) => add(n.expression),
    ImportExpression: (n) => add(n.source),
    CallExpression: (n) => {
      if (n.callee.type === 'Identifier' && n.callee.name === 'require') add(n.arguments[0]);
    },
  }).visit(parsed.program);
  return names;
}

const unitTest = /\.test\.[cm]?[jt]sx?$/;
export function violation(from, to) {
  if (unitTest.test(to)) return 'test dependency in production';
  const a = workspace(from),
    b = workspace(to);
  if (['test', 'tools'].includes(b) && a !== b) return 'test or build dependency in production';
  if (a !== b && b.startsWith('apps/')) return 'app implementation is private';
  if (a !== b && b === 'packages/test-support') return 'test dependency in production';
  if (a === 'apps/desktop' && a === b && from.split('/')[2] !== to.split('/')[2])
    return 'use the desktop bridge contract';
  if (b === 'packages/client' && a !== b && a !== 'apps/web')
    return 'Client is private to browser entry points';
  if (browser.test(from) && (privileged.test(to) || isBuiltin(to) || to === 'electron'))
    return 'privileged import in browser code';
  if (a === 'packages/protocol' && (to === 'react' || (a !== b && b.startsWith('packages/'))))
    return 'protocol must stay independent';
  const allowed = browserDependencies.get(a);
  if (allowed && a !== b && b.startsWith('packages/') && !allowed.has(b))
    return 'dependency outside the browser workspace boundary';
  if (a === 'apps/cloud' && b === 'packages/workspace') return 'Cloud must use a shared contract';
  return null;
}

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = dir + '/' + entry.name;
    if (
      entry.isDirectory() &&
      !['node_modules', 'out', 'dist', 'vendor', 'target'].includes(entry.name)
    )
      yield* sources(file);
    if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name)) yield file;
  }
}
export function placementError(file) {
  if (file.startsWith('test/fixtures/')) return null;
  if (!/\/[a-z0-9]+(?:[.-][a-z0-9]+)*\.[cm]?[jt]sx?$/.test(file))
    return 'use lowercase kebab-case for source files';
  if (/\.e2e\.mjs$/.test(file) && !/^test\/e2e\/scenarios\/[^/]+\//.test(file))
    return 'place scenarios under test/e2e/scenarios/<feature>';
  if (/\.(spec|test)\.[cm]?[jt]sx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    return 'use .test.ts or .test.tsx so Vitest discovers the suite';
  if (
    file.startsWith('test/unit/') ||
    (unitTest.test(file) &&
      file.startsWith('test/') &&
      !/^test\/(e2e|integration|repository)\//.test(file))
  )
    return 'place unit tests beside the module under test';
  return null;
}

export function check(roots = ['apps', 'packages']) {
  const runtime = new Map();
  const errors = [],
    edges = new Map(),
    manifests = new Map();
  for (const entry of readdirSync('.', { withFileTypes: true })) {
    if (entry.isDirectory() && ['src', 'shared', 'common', 'utils'].includes(entry.name))
      errors.push(
        'Root directory ' + entry.name + ' is forbidden. Use an application or a named package.',
      );
  }
  for (const root of ['apps', 'packages', 'tools', 'test']) {
    if (!existsSync(root)) continue;
    for (const file of sources(root)) {
      const error = placementError(file);
      if (error) errors.push(file + ': ' + error);
    }
  }
  let count = 0;
  for (const root of roots)
    for (const from of sources(root)) {
      if (unitTest.test(from)) continue;
      count++;
      const a = workspace(from);
      const text = readFileSync(from, 'utf8');
      const values = imports(from, text, true);
      const targets = [];
      runtime.set(from, targets);
      for (const name of imports(from, text)) {
        const local = name.startsWith('.') || name.startsWith('@conduit/');
        const resolved = resolveImport(from, name);
        if (!resolved && local) {
          errors.push(from + ' → ' + name + ': unresolved');
          continue;
        }
        const dest = resolved ?? name;
        const to = project.test(dest) ? dest : name;
        if (values.has(name)) targets.push(to);
        const b = workspace(to),
          reason = violation(from, to);
        if (reason) errors.push(from + ' → ' + to + ': ' + reason);
        if (a !== b && b.startsWith('packages/')) {
          if (!edges.has(a)) edges.set(a, new Set());
          edges.get(a).add(b);
        }
        if (a === b || !b.startsWith('packages/')) continue;
        if (!manifests.has(b))
          manifests.set(b, JSON.parse(readFileSync(b + '/package.json', 'utf8')));
        if (!Object.values(manifests.get(b).exports ?? {}).includes('.' + to.slice(b.length)))
          errors.push(from + ' → ' + to + ': private module');
        if (!reason) {
          if (!manifests.has(a))
            manifests.set(a, JSON.parse(readFileSync(a + '/package.json', 'utf8')));
          if (!manifests.get(a).dependencies?.[manifests.get(b).name])
            errors.push(from + ' → ' + to + ': undeclared workspace dependency');
        }
      }
    }
  // Follow value imports through shared code even when a barrel hides the final dependency.
  const checked = new Set();
  function reachable(file, path) {
    if (checked.has(file)) return;
    checked.add(file);
    for (const target of runtime.get(file) ?? []) {
      if (
        privileged.test(target) ||
        isBuiltin(target) ||
        target === 'electron' ||
        target === 'packages/git/git-exec.ts'
      )
        errors.push(
          [...path, file, target].join(' → ') + ': privileged dependency reachable from browser',
        );
      else if (runtime.has(target)) reachable(target, [...path, file]);
    }
  }
  for (const file of runtime.keys()) if (browser.test(file)) reachable(file, []);
  const seen = new Set();
  function visit(key, chain) {
    if (chain.includes(key)) {
      errors.push('workspace cycle: ' + [...chain, key].join(' → '));
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    for (const child of edges.get(key) ?? []) visit(child, [...chain, key]);
  }
  for (const key of edges.keys()) visit(key, []);
  if (errors.length) throw Error(errors.join('\n'));
  console.log('Workspace boundaries passed for ' + count + ' files');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) check();
