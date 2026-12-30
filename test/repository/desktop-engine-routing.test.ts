import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import { HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { expect, it } from 'vitest';

type Node = { type: string } & Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return !!value && typeof value === 'object' && 'type' in value && typeof value.type === 'string';
}

function* nodes(value: unknown): Generator<Node> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodes(item);
  } else if (isNode(value)) {
    yield value;
    for (const child of Object.values(value)) yield* nodes(child);
  }
}

function name(value: unknown): string | undefined {
  if (!isNode(value)) return;
  if (value.type === 'Identifier' && typeof value.name === 'string') return value.name;
  if (value.type === 'StringLiteral' && typeof value.value === 'string') return value.value;
  if (value.type === 'MemberExpression') {
    const object = name(value.object);
    const property = name(value.property);
    if (object && property) return `${object}.${property}`;
  }
}

const delegates = new Set([
  'callServer',
  'workbench.post',
  'openRepoRequest',
  'mutateSession',
  'removeSession',
  'timerCall',
  'terminals.start',
  'terminals.input',
  'terminals.submit',
  'terminals.resize',
  'terminals.facts',
  'terminals.dispose',
  'terminals.resolveConversationResume',
  'terminals.retryLaunch',
]);

function parser(file: string) {
  return parse(readFileSync(join(__dirname, '../..', file), 'utf8'), {
    sourceType: 'module',
    plugins: ['typescript'],
  });
}

it('delegates Desktop handlers for engine-owned messages', () => {
  const root = parser('apps/desktop/main/main.ts');
  const dispatch = [...nodes(root)].find(
    (n) => n.type === 'SwitchStatement' && name(n.discriminant) === 'm.type',
  );
  if (!dispatch || !Array.isArray(dispatch.cases)) throw Error('Desktop message switch is missing');
  const rules = new Map(Object.entries(HOST_RULES));
  const violations: string[] = [];
  let labels: string[] = [];
  for (const branch of dispatch.cases) {
    if (!isNode(branch) || !Array.isArray(branch.consequent)) continue;
    const label = name(branch.test);
    if (label && rules.get(label)?.owner === 'engine') labels.push(label);
    if (!branch.consequent.length) continue;
    const delegatesToEngine = [...nodes(branch.consequent)].some(
      (node) => node.type === 'CallExpression' && delegates.has(name(node.callee) ?? ''),
    );
    if (!delegatesToEngine) violations.push(...labels);
    labels = [];
  }
  expect(violations.sort()).toEqual([]);
});

// The two halves of what a window says is quiet elsewhere: heard, and forgotten with the window.
it('hands a window’s quiet state to its keeper, and drops it with the window', () => {
  const root = parser('apps/desktop/main/main.ts');
  const calls = (value: unknown) =>
    [...nodes(value)].flatMap((n) => (n.type === 'CallExpression' ? [name(n.callee)] : []));
  const handled = [...nodes(root)].find(
    (n) => n.type === 'SwitchCase' && name(n.test) === 'attention:quietThere',
  );
  expect(calls(handled)).toContain('quietThere.report');
  const closed = [...nodes(root)].find(
    (n) => n.type === 'ObjectProperty' && name(n.key) === 'onClosed' && calls(n.value).length > 3,
  );
  expect(calls(closed)).toContain('quietThere.drop');
});
