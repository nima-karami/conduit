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

function hasJsx(node) {
  for (const child of walk(node)) {
    if (child.type === 'JSXElement' || child.type === 'JSXFragment') return true;
  }
  return false;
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

function declarationMap(body) {
  const declarations = new Map();
  const exported = new Set();
  for (const item of body) {
    const isExport =
      item.type === 'ExportNamedDeclaration' || item.type === 'ExportDefaultDeclaration';
    const declaration = isExport ? item.declaration : item;
    if (isExport && !item.source) {
      for (const specifier of item.specifiers ?? []) exported.add(nameOf(specifier.local));
    }
    if (functionKinds.has(declaration?.type) || declaration?.type === 'ClassDeclaration') {
      if (declaration.id) {
        declarations.set(declaration.id.name, declaration);
        if (isExport) exported.add(declaration.id.name);
      }
    } else if (declaration?.type === 'VariableDeclaration' && declaration.kind === 'const') {
      for (const { id, init } of declaration.declarations) {
        if (id.type !== 'Identifier') continue;
        declarations.set(id.name, unwrap(init));
        if (isExport) exported.add(id.name);
      }
    } else if (item.type === 'ExportDefaultDeclaration' && declaration?.type === 'Identifier') {
      exported.add(declaration.name);
    }
  }
  return { declarations, exported };
}

function returnsComponent(factory) {
  if (!functionKinds.has(factory?.type)) return false;
  const body = factory.body;
  if (!body) return false;
  if (body.type !== 'BlockStatement') {
    const result = unwrap(body);
    return functionKinds.has(result.type) && hasJsx(result.body);
  }
  const { declarations } = declarationMap(body.body);
  for (const node of walk(body, (child) => !functionKinds.has(child.type))) {
    if (node.type !== 'ReturnStatement') continue;
    const result = unwrap(node.argument);
    const fn = result?.type === 'Identifier' ? declarations.get(result.name) : result;
    if (functionKinds.has(fn?.type) && hasJsx(fn.body)) return true;
  }
  return false;
}

function isComponent(node, declarations) {
  if (functionKinds.has(node?.type) || node?.type === 'ClassDeclaration') return hasJsx(node.body);
  if (node?.type !== 'CallExpression') return false;
  const { callee } = node;
  const name =
    callee.type === 'MemberExpression' && !callee.computed
      ? nameOf(callee.property)
      : nameOf(callee);
  return name === 'memo' || name === 'forwardRef'
    ? node.arguments.some(hasJsx)
    : callee.type === 'Identifier' && returnsComponent(declarations.get(name));
}

function componentsInProgram(program, file) {
  const { declarations, exported } = declarationMap(program.body);
  return [...declarations].flatMap(([name, node]) =>
    /^[A-Z]/.test(name) && isComponent(node, declarations)
      ? [{ id: `${file}#${name}`, name, file, exported: exported.has(name) }]
      : [],
  );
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
              : nameOf(specifier.imported ?? specifier.local),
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
