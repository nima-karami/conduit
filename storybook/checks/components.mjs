import { readdirSync, readFileSync } from 'node:fs';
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

const isPascal = (name) =>
  typeof name === 'string' && /^(?:[A-Z]$|[A-Z][a-zA-Z0-9]*[a-z])/.test(name);
const wrappers = new Set(['memo', 'forwardRef', 'lazy']);
const rendersElement = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);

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
        if (id.type !== 'Identifier') continue;
        declarations.set(id.name, unwrap(init));
        if (named) exports.set(id.name, { local: id.name });
      }
    }
  }
  return { declarations, exports, imports };
}

function factoryReturnsComponent(factory, imports) {
  if (!functionKinds.has(factory?.type) || !factory.body) return false;
  const { body } = factory;
  if (body.type !== 'BlockStatement') {
    const result = unwrap(body);
    return functionKinds.has(result.type) && renders(result.body, imports);
  }
  const { declarations } = moduleBindings(body.body);
  for (const node of walk(body, (child) => !functionKinds.has(child.type))) {
    if (node.type !== 'ReturnStatement') continue;
    const result = unwrap(node.argument);
    const fn = result?.type === 'Identifier' ? declarations.get(result.name) : result;
    if (functionKinds.has(fn?.type) && renders(fn.body, imports)) return true;
  }
  return false;
}

function classify(node, bindings, seen = new Set()) {
  if (!node || seen.has(node)) return 'unknown';
  seen.add(node);
  const { declarations, imports } = bindings;
  if (node.type === 'Identifier') {
    if (imports.has(node.name) && isPascal(node.name)) return 'component';
    return classify(declarations.get(node.name), bindings, seen);
  }
  if (functionKinds.has(node.type) || node.type === 'ClassDeclaration') {
    return renders(node.body, imports) ? 'component' : 'unknown';
  }
  if (node.type === 'MemberExpression' && !node.computed && nameOf(node.property) === 'Provider') {
    return 'context';
  }
  if (node.type !== 'CallExpression') return 'unknown';

  const name = callName(node.callee, imports);
  if (name === 'createContext') return 'context';
  if (wrappers.has(name)) {
    if (
      name === 'lazy' ||
      node.arguments.some((arg) => classify(unwrap(arg), bindings, new Set(seen)) === 'component')
    ) {
      return 'component';
    }
    return 'unknown';
  }
  if (node.callee.type === 'Identifier') {
    const local = node.callee.name;
    if (
      factoryReturnsComponent(declarations.get(local), imports) ||
      (!rendersElement.has(name) && imports.has(local))
    ) {
      return 'component';
    }
  }
  return 'unknown';
}

function componentsInProgram(program, file) {
  const bindings = moduleBindings(program.body);
  const { declarations, exports } = bindings;
  const madePublic = new Set(
    [...exports.values()].filter(({ source }) => !source).map(({ local }) => local),
  );
  const entries = [];
  const entry = (name, exported) => ({ id: `${file}#${name}`, name, file, exported });
  const byLocal = new Map();
  for (const [name, binding] of exports) {
    if (name !== 'default' && !isPascal(name)) continue;
    const node = binding.node ?? declarations.get(binding.local);
    const kind =
      binding.source || (!node && bindings.imports.has(binding.local))
        ? 'component'
        : classify(node, bindings);
    if (kind === 'unknown') throw new Error(`Cannot classify capitalized export ${file}#${name}`);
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

export function componentsIn(source, file) {
  const path = normalize(file);
  return componentsInProgram(parseSource(source, path), path);
}

function targetFile(from, source, files) {
  if (!source.startsWith('.')) return undefined;
  const base = posix.join(posix.dirname(from), source.replace(/\.js$/, ''));
  return [base, `${base}.tsx`, `${base}/index.tsx`].find((file) => files.has(file));
}

export function catalogue(root) {
  const files = new Map();
  for (const path of sourceFiles(join(root, 'webview'), '.tsx').sort()) {
    const file = normalize(relative(root, path));
    const program = parseSource(readFileSync(path, 'utf8'), file);
    const entries = componentsInProgram(program, file).map((entry) => ({
      ...entry,
      importedBy: [],
    }));
    files.set(file, { entries, program });
  }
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
