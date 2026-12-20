import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parseSource, sourceFiles } from '../../storybook/checks/components.mjs';
import { motionSettings } from '../../storybook/checks/render-judge.mjs';

interface Node {
  type: string;
  [key: string]: unknown;
}
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Every node, with the name of the module-level export or variable it sits in. */
function* nodes(value: unknown, owner = ''): Generator<{ node: Node; owner: string }> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodes(item, owner);
    return;
  }
  if (!isNode(value)) return;
  const inner =
    owner === '' && value.type === 'VariableDeclarator' && isNode(value.id)
      ? String(value.id.name)
      : owner;
  yield { node: value, owner: inner };
  for (const child of Object.values(value)) yield* nodes(child, inner);
}

const keyName = (key: unknown) => (isNode(key) ? (key.name ?? key.value) : undefined);

/** Where a source sets a `motion` parameter, however it is spelled, or reuses the story that may. */
function motionOptIns(source: string, file: string): string[] {
  const found: string[] = [];
  for (const { node, owner } of nodes(parseSource(source, file).body)) {
    if (node.type === 'Property' && keyName(node.key) === 'motion') found.push(`sets in ${owner}`);
    if (
      node.type === 'AssignmentExpression' &&
      isNode(node.left) &&
      keyName(node.left.property) === 'motion'
    )
      found.push(`assigns in ${owner}`);
    if (node.type === 'Identifier' && node.name === 'Flow' && owner !== 'Flow')
      found.push(`reuses Flow in ${owner}`);
    if (
      node.type === 'ImportDeclaration' &&
      /animated-bg\.stories/.test(String(keyName(node.source)))
    )
      found.push('imports the Flow stories');
  }
  return found;
}

it('allows browser and app motion only when a story explicitly opts in', () => {
  expect(motionSettings(undefined)).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('reduced')).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('allowed')).toEqual({ media: 'no-preference', global: 'off' });
});

it('reserves the render motion opt-in for the Flow background story', () => {
  const root = resolve('storybook');
  const optIns = ['stories', 'fixtures', 'lib']
    .flatMap((dir) => ['.ts', '.tsx'].flatMap((suffix) => sourceFiles(resolve(root, dir), suffix)))
    .flatMap((file) =>
      motionOptIns(readFileSync(file, 'utf8'), file).map(
        (what) => `${relative(root, file).replaceAll('\\', '/')} ${what}`,
      ),
    );
  expect(optIns).toEqual(['stories/components/animated-bg.stories.tsx sets in Flow']);
});

it.each([
  ['a double-quoted key', `export const A = { parameters: { "motion": "allowed" } };`],
  ['a value held in a constant', `export const A = { parameters: { motion: MODE } };`],
  ['a shorthand', `export const A = { parameters: { motion } };`],
  ['a template value', 'export const A = { parameters: { motion: `allowed` } };'],
  ['an assignment', `A.parameters.motion = 'allowed';`],
  ['a story spread from Flow', `export const A = { ...Flow };`],
])('sees an opt-in written as %s', (_, source) => {
  expect(motionOptIns(source, 'a.tsx')).toHaveLength(1);
});
