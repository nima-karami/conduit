import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { parseSync } from 'oxc-parser';

const normalize = (file) => file.replaceAll('\\', '/');
const functionKinds = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

export function parseSource(source, file) {
  const result = parseSync(file, source);
  if (result.errors.length) {
    throw new Error(`${file}: ${result.errors.map(({ message }) => message).join('; ')}`);
  }
  return result.program;
}

export function isTestSource(file) {
  return /\.test\.tsx?$/.test(file);
}

export function sourceFiles(root, suffix) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const file = join(root, entry.name);
    if (entry.isDirectory()) return sourceFiles(file, suffix);
    return entry.isFile() && entry.name.endsWith(suffix) ? [file] : [];
  });
}

function* walk(node, descend = () => true) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child, descend);
    return;
  }
  if (typeof node.type !== 'string') return;
  yield node;
  if (descend(node)) {
    for (const child of Object.values(node)) yield* walk(child, descend);
  }
}

function unwrap(node) {
  while (
    node &&
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
      'ParenthesizedExpression',
    ].includes(node.type)
  ) {
    node = node.expression;
  }
  return node;
}

function nameOf(node) {
  return node?.name ?? node?.value;
}

const isPascal = (name) => typeof name === 'string' && /^[A-Z][a-zA-Z0-9]*$/.test(name);
const wrappers = new Set(['memo', 'forwardRef', 'lazy']);
const rendersElement = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV', 'createPortal']);

function callName(callee, imports) {
  if (callee?.type === 'Identifier') return imports.get(callee.name)?.name ?? callee.name;
  if (callee?.type === 'MemberExpression' && !callee.computed) return nameOf(callee.property);
}

function renders(node, imports) {
  for (const child of walk(node)) {
    if (child.type === 'JSXElement' || child.type === 'JSXFragment') return true;
    if (child.type === 'CallExpression' && rendersElement.has(callName(child.callee, imports)))
      return true;
  }
  return false;
}

function moduleBindings(body) {
  const declarations = new Map();
  const exports = new Map();
  const imports = new Map();
  const diagnostics = [];
  for (const item of body) {
    if (item.type === 'ImportDeclaration' && item.importKind !== 'type') {
      for (const spec of item.specifiers) {
        if (spec.importKind === 'type') continue;
        imports.set(spec.local.name, {
          name: nameOf(spec.imported ?? spec.local),
          source: item.source.value,
        });
      }
      continue;
    }

    if (item.type === 'ExportAllDeclaration' && item.exportKind !== 'type') {
      diagnostics.push(`star export from ${item.source.value}; name its exports explicitly`);
    }
    const named = item.type === 'ExportNamedDeclaration' && item.exportKind !== 'type';
    if (item.type === 'ExportDefaultDeclaration') {
      const node = unwrap(item.declaration);
      const local = node.type === 'Identifier' ? node.name : node.id?.name;
      exports.set('default', { local, node });
      if (local && node.type !== 'Identifier') declarations.set(local, node);
      continue;
    }
    const declaration = named ? item.declaration : item;
    if (named) {
      for (const spec of item.specifiers) {
        if (spec.exportKind === 'type') continue;
        exports.set(nameOf(spec.exported), {
          local: nameOf(spec.local),
          source: item.source?.value,
        });
      }
    }
    if (functionKinds.has(declaration?.type) || declaration?.type === 'ClassDeclaration') {
      if (!declaration.id) continue;
      const local = declaration.id.name;
      declarations.set(local, declaration);
      if (named) exports.set(local, { local });
    } else if (declaration?.type === 'VariableDeclaration') {
      for (const { id, init } of declaration.declarations) {
        if (id.type !== 'Identifier') {
          if (named)
            diagnostics.push(
              `destructured export at offset ${id.start}; export individual bindings`,
            );
          continue;
        }
        declarations.set(id.name, unwrap(init));
        if (named) exports.set(id.name, { local: id.name });
      }
    }
  }
  return { declarations, exports, imports, diagnostics };
}

function functionReturns(body) {
  if (!body) return [];
  if (body.type !== 'BlockStatement') return [unwrap(body)];
  return [
    ...walk(body, (child) => !functionKinds.has(child.type) && child.type !== 'ClassDeclaration'),
  ]
    .filter((child) => child.type === 'ReturnStatement')
    .map((child) => unwrap(child.argument));
}

function rendersChildren(node) {
  if (node?.type === 'Identifier') return node.name === 'children';
  if (node?.type === 'MemberExpression' && !node.computed)
    return nameOf(node.property) === 'children';
  if (node?.type === 'ConditionalExpression')
    return rendersChildren(node.consequent) || rendersChildren(node.alternate);
  if (node?.type === 'LogicalExpression')
    return rendersChildren(node.left) || rendersChildren(node.right);
  return node?.type === 'Literal' && node.value === null;
}

function bindingFor(name, scope, seen) {
  if (scope.declarations.has(name)) return { node: scope.declarations.get(name), scope };
  const reference = scope.imports.get(name);
  return reference && scope.resolveImport(reference, seen);
}

function factoryResult(factory, scope, seen) {
  if (!functionKinds.has(factory?.type) || !factory.body) return 'unknown';
  if (seen.has(factory)) return 'unknown';
  seen.add(factory);
  const local = moduleBindings(factory.body.body ?? []).declarations;
  const nested = { ...scope, declarations: new Map([...scope.declarations, ...local]) };
  const results = functionReturns(factory.body).map((node) =>
    classify(node, nested, new Set(seen)),
  );
  if (results.includes('component')) return 'component';
  return results.length > 0 && results.every((kind) => kind === 'data') ? 'data' : 'unknown';
}

function classify(node, scope, seen = new Set()) {
  if (!node || seen.has(node)) return 'unknown';
  seen.add(node);
  const { imports } = scope;
  if (node.type === 'Identifier') {
    const binding = bindingFor(node.name, scope, seen);
    return binding ? classify(binding.node, binding.scope, seen) : 'unknown';
  }
  if (functionKinds.has(node.type)) {
    const results = functionReturns(node.body);
    if (renders(node.body, imports) || results.some(rendersChildren)) return 'component';
    if (
      !results.length ||
      results.every((result) => classify(result, scope, new Set(seen)) === 'data')
    )
      return 'data';
    return 'unknown';
  }
  if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
    return node.body.body.some(
      (method) =>
        nameOf(method.key) === 'render' &&
        (renders(method.value?.body, imports) ||
          functionReturns(method.value?.body).some(rendersChildren)),
    )
      ? 'component'
      : 'data';
  }
  if (
    ['ObjectExpression', 'ArrayExpression', 'Literal', 'TemplateLiteral', 'NewExpression'].includes(
      node.type,
    )
  )
    return 'data';
  if (node.type === 'MemberExpression' && !node.computed && nameOf(node.property) === 'Provider')
    return 'context';
  if (node.type !== 'CallExpression') return 'unknown';

  const name = callName(node.callee, imports);
  if (name === 'createContext') return 'context';
  if (wrappers.has(name)) {
    if (
      name === 'lazy' ||
      node.arguments.some((arg) => classify(unwrap(arg), scope, new Set(seen)) === 'component')
    )
      return 'component';
    return 'unknown';
  }
  if (rendersElement.has(name)) return 'data';
  if (node.callee.type === 'Identifier') {
    const binding = bindingFor(node.callee.name, scope, seen);
    if (binding) return factoryResult(binding.node, binding.scope, seen);
  }
  return 'unknown';
}

function createScopes(loadSource) {
  const scopes = new Map();
  function scopeFor(file, program) {
    if (scopes.has(file)) return scopes.get(file);
    const scope = {
      ...moduleBindings(program.body),
      resolveImport({ source, name }, seen) {
        if (!source.startsWith('.')) return undefined;
        const base = posix.join(posix.dirname(file), source.replace(/\.[cm]?js$/, ''));
        for (const candidate of [
          base,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ]) {
          if (scopes.has(candidate)) return exportedBinding(scopes.get(candidate), name, seen);
          const code = loadSource(candidate);
          if (code === undefined) continue;
          return exportedBinding(scopeFor(candidate, parseSource(code, candidate)), name, seen);
        }
      },
    };
    scopes.set(file, scope);
    return scope;
  }
  return scopeFor;
}

function exportedBinding(scope, name, seen = new Set()) {
  const binding = scope.exports.get(name);
  if (!binding || seen.has(binding)) return undefined;
  seen.add(binding);
  if (binding.source)
    return scope.resolveImport({ source: binding.source, name: binding.local }, seen);
  return binding.node ? { node: binding.node, scope } : bindingFor(binding.local, scope, seen);
}

function componentsInProgram(bindings, file, report) {
  for (const diagnostic of bindings.diagnostics) report(`${file}: ${diagnostic}`);
  const { declarations, exports } = bindings;
  const madePublic = new Set(
    [...exports.values()].filter(({ source }) => !source).map(({ local }) => local),
  );
  const entries = [];
  const entry = (name, exported) => ({ id: `${file}#${name}`, name, file, exported });
  const byLocal = new Map();
  for (const [name, binding] of exports) {
    if (name !== 'default' && !isPascal(name)) continue;
    let kind;
    try {
      const target = exportedBinding(bindings, name);
      kind = target ? classify(target.node, target.scope) : 'unknown';
    } catch (error) {
      report(`${file}#${name}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (kind === 'unknown') report(`Cannot classify capitalized export ${file}#${name}`);
    if (kind !== 'component') continue;
    if (binding.local) {
      const aliases = byLocal.get(binding.local) ?? [];
      aliases.push(name);
      byLocal.set(binding.local, aliases);
    } else {
      entries.push(entry(name, true));
    }
  }
  for (const [local, node] of declarations) {
    if (byLocal.has(local)) {
      entries.push(...byLocal.get(local).map((name) => entry(name, true)));
    } else if (
      !madePublic.has(local) &&
      isPascal(local) &&
      classify(node, bindings) === 'component'
    ) {
      entries.push(entry(local, false));
    }
  }
  for (const [local, names] of byLocal) {
    if (!declarations.has(local)) entries.push(...names.map((name) => entry(name, true)));
  }
  return entries;
}

function throwDiagnostics(problems) {
  if (problems.length) throw new Error(problems.join('\n'));
}

export function componentsIn(
  source,
  file,
  loadSource = (path) =>
    statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : undefined,
) {
  const path = normalize(file);
  const problems = [];
  const scopeFor = createScopes(loadSource);
  const entries = componentsInProgram(scopeFor(path, parseSource(source, path)), path, (problem) =>
    problems.push(problem),
  );
  throwDiagnostics(problems);
  return entries;
}

function targetFile(from, source, files) {
  if (!source.startsWith('.')) return undefined;
  const base = posix.join(posix.dirname(from), source.replace(/\.js$/, ''));
  return [base, `${base}.tsx`, `${base}/index.tsx`].find((file) => files.has(file));
}

export function catalogue(root, onProblem) {
  const files = new Map();
  const problems = [];
  const report = onProblem ?? ((problem) => problems.push(problem));
  const scopeFor = createScopes((file) => {
    const path = join(root, file);
    return statSync(path, { throwIfNoEntry: false })?.isFile()
      ? readFileSync(path, 'utf8')
      : undefined;
  });
  const paths = ['packages/client', 'packages/ui'].flatMap((dir) =>
    sourceFiles(join(root, dir), '.tsx').filter((file) => !isTestSource(file)),
  );
  for (const path of paths.sort()) {
    const file = normalize(relative(root, path));
    try {
      const program = parseSource(readFileSync(path, 'utf8'), file);
      const entries = componentsInProgram(scopeFor(file, program), file, report).map((entry) => ({
        ...entry,
        importedBy: [],
      }));
      files.set(file, { entries, program });
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
    }
  }
  throwDiagnostics(problems);
  for (const [file, { entries, program }] of files) {
    if (entries.length === 0) continue;
    const ids = entries.map(({ id }) => id);
    for (const node of program.body) {
      if (node.type !== 'ImportDeclaration' || node.importKind === 'type') continue;
      const target = targetFile(file, node.source.value, files);
      if (!target) continue;
      const names = new Set(
        node.specifiers
          .filter(({ importKind }) => importKind !== 'type')
          .map((specifier) =>
            specifier.type === 'ImportNamespaceSpecifier'
              ? '*'
              : specifier.type === 'ImportDefaultSpecifier'
                ? 'default'
                : nameOf(specifier.imported),
          ),
      );
      for (const entry of files.get(target).entries) {
        if (entry.exported && (names.has(entry.name) || names.has('*'))) {
          entry.importedBy = [...new Set([...entry.importedBy, ...ids])];
        }
      }
    }
  }
  return [...files.values()].flatMap(({ entries }) => entries);
}
