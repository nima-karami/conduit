// An error that is ignored says why, or it is logged. See docs/specs/2026-12-26-observability.md §3.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from '@babel/parser';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');

type Node = { type: string; start: number; end: number } & Record<string, unknown>;

const isNode = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';

/** `() => {}`, `() => undefined` and `() => void 0`: a handler that does nothing at all. */
function doesNothing(handler: unknown): boolean {
  if (!isNode(handler) || !/^(Arrow)?FunctionExpression$/.test(handler.type)) return false;
  const body = handler.body as Node;
  if (body.type === 'BlockStatement') return !(body.body as Node[]).length;
  return body.type === 'UnaryExpression'
    ? body.operator === 'void'
    : body.type === 'Identifier' && body.name === 'undefined';
}

/** The lines where an error is ignored without a comment in the handler, on its lines or just above. */
function silent(source: string): number[] {
  const tree = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] });
  const lineOf = (at: number) => source.slice(0, at).split('\n').length;
  const commented = new Set(
    (tree.comments ?? []).flatMap(({ loc }) => {
      const [from, to] = [loc?.start.line ?? 0, loc?.end.line ?? 0];
      return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    }),
  );
  const found: number[] = [];
  function walk(node: Node, statement: Node): void {
    const { callee } = node;
    const ignored =
      node.type === 'CatchClause'
        ? !(node.body as Node & { body: Node[] }).body.length && node
        : isNode(callee) &&
          isNode(callee.property) &&
          callee.property.name === 'catch' &&
          doesNothing((node.arguments as Node[])[0]) &&
          (node.arguments as Node[])[0];
    if (ignored) {
      const [from, to] = [lineOf(ignored.start), lineOf(ignored.end)];
      const lines = Array.from({ length: to - from + 1 }, (_, i) => from + i);
      // Above the handler, or above the statement that a long chain belongs to.
      const above = [from - 1, lineOf(statement.start) - 1];
      if (![...lines, ...above].some((line) => commented.has(line))) found.push(from);
    }
    for (const child of Object.values(node).flat())
      if (isNode(child))
        walk(child, /(Statement|Declaration)$/.test(child.type) ? child : statement);
  }
  const program = tree.program as unknown as Node;
  walk(program, program);
  return found;
}

/** Changed on other branches, so their places are looked at once those have merged. */
const WAITING = [
  'apps/engine/domain/index.ts',
  'apps/engine/library/connected-folders.ts',
  'apps/engine/workbench/files/uploads.ts',
  'apps/engine/workbench/preview/confine.ts',
  'packages/client/host/transport.ts',
  'packages/client/pdf/pdf-viewer.tsx',
  'packages/workspace/workbench/place-new.ts',
];

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (/^(node_modules|out|dist|testing|test-support)$/.test(entry.name)) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|stories|fake|d)\.tsx?$/.test(entry.name)
      ? [relative(root, full).replaceAll('\\', '/')]
      : [];
  });

it('has no error that is ignored without a reason', () => {
  const found = new Map<string, number[]>();
  for (const file of ['apps', 'packages'].flatMap((dir) => sources(join(root, dir)))) {
    const lines = silent(readFileSync(join(root, file), 'utf8'));
    if (lines.length) found.set(file, lines);
  }
  const problems = [...found].filter(([file]) => !WAITING.includes(file));
  expect(problems.map(([file, lines]) => `${file}:${lines}`)).toEqual([]);
  expect(WAITING.filter((file) => !found.has(file))).toEqual([]);
});

it.each([
  ['an empty catch', 'try { a() } catch {}'],
  ['an empty handler', 'a().catch(() => {});'],
  ['a handler that gives undefined', 'const b = await a().catch(() => undefined);'],
  ['an empty function', 'a()?.catch(function () {});'],
  ['a comment further up', '// why\nb();\na().catch(() => {});'],
])('finds %s', (_, source) => {
  expect(silent(source)).toHaveLength(1);
});

it.each([
  ['a reason in the catch', 'try { a() } catch {\n// why\n}'],
  ['a reason above', '// why\na().catch(() => {});'],
  ['a reason above a long chain', '// why\nvoid a()\n.then(b)\n.catch(() => {});'],
  ['a reason beside it', 'a().catch(() => {}); // why'],
  ['a handler that acts', 'a().catch((error) => log.warn("a", "b", { error }));'],
  ['a fallback', 'const b = await a().catch(() => null);'],
])('accepts %s', (_, source) => {
  expect(silent(source)).toEqual([]);
});
