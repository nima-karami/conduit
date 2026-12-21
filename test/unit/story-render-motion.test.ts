import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parseSource, sourceFiles } from '../../storybook/checks/components.mjs';
import { motionSettings, storyMedia } from '../../storybook/checks/render-judge.mjs';

interface Node {
  type: string;
  [key: string]: unknown;
}
const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

/** Every node, with the module-level variable it sits in and the nodes above it inside that. */
function* nodes(
  value: unknown,
  owner = '',
  above: Node[] = [],
): Generator<{ node: Node; owner: string; above: Node[] }> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodes(item, owner, above);
    return;
  }
  if (!isNode(value)) return;
  const declares = owner === '' && value.type === 'VariableDeclarator' && isNode(value.id);
  const inner = declares ? String((value.id as Node).name) : owner;
  const path = declares ? [] : [...above, value];
  yield { node: value, owner: inner, above };
  for (const [key, child] of Object.entries(value)) {
    if (key === 'type') continue;
    yield* nodes(
      child,
      inner || (value.type === 'ExportDefaultDeclaration' ? 'default' : ''),
      path,
    );
  }
}

/** A key's name when the source spells it out; null when only running the code would tell. */
function keyName(key: unknown, computed: unknown): string | null {
  if (!isNode(key)) return null;
  if (!computed && key.type === 'Identifier') return String(key.name);
  if (key.type === 'Literal') return String(key.value);
  if (key.type === 'TemplateLiteral' && (key.expressions as unknown[]).length === 0)
    return String(((key.quasis as Node[])[0].value as { cooked: string }).cooked);
  return null;
}

const WRAPPERS = new Set([
  'ObjectExpression',
  'TSSatisfiesExpression',
  'TSAsExpression',
  'ParenthesizedExpression',
]);

/** `Owner.parameters.motion` for a property reached only through object literals; `Owner…motion`
 *  when anything else sits between, which Storybook would never read as a story parameter. */
function where(owner: string, above: Node[], last: string): string {
  const keys: string[] = [];
  let direct = true;
  for (const node of above) {
    if (node.type === 'Property') keys.push(keyName(node.key, node.computed) ?? '[computed]');
    else if (!WRAPPERS.has(node.type) && node.type !== 'ExportDefaultDeclaration') direct = false;
  }
  return direct ? [owner, ...keys, last].join('.') : `${owner}…${last}`;
}

const literalText = (value: unknown) =>
  isNode(value) && value.type === 'Literal' ? JSON.stringify(value.value) : '<not a literal>';

/** The variables Storybook reads as stories or as the meta: the exports and the default export. */
function storyOwners(body: readonly unknown[]): Set<string> {
  const owners = new Set(['default']);
  for (const node of body) {
    if (!isNode(node)) continue;
    const declaration = isNode(node.declaration) ? node.declaration : null;
    if (node.type === 'ExportNamedDeclaration' && declaration?.type === 'VariableDeclaration')
      for (const d of declaration.declarations as Node[])
        if (isNode(d.id)) owners.add(String(d.id.name));
    if (node.type === 'ExportDefaultDeclaration' && declaration?.type === 'Identifier')
      owners.add(String(declaration.name));
  }
  return owners;
}

/** True for an object a story parameter can be a key of: a story or meta object, or its
 *  `parameters`. */
function holdsParameters(above: Node[], story: boolean) {
  const parent = above.at(-1);
  const property = above.at(-2);
  if (parent?.type !== 'ObjectExpression') return false;
  if (property?.type === 'Property')
    return keyName(property.key, property.computed) === 'parameters';
  return story && above.every((n) => WRAPPERS.has(n.type) || n.type === 'ExportDefaultDeclaration');
}

const isParameters = (node: unknown) =>
  isNode(node) &&
  ((node.type === 'Identifier' && node.name === 'parameters') ||
    (node.type === 'MemberExpression' && keyName(node.property, node.computed) === 'parameters'));

/** Every place a source sets a `motion` parameter, with where and what it sets, plus each way a
 *  story could pick up one this scan can't see: a computed key, or reusing the Flow story. */
function motionOptIns(source: string, file: string): string[] {
  const { body } = parseSource(source, file);
  const stories = storyOwners(body);
  const found: string[] = [];
  for (const { node, owner, above } of nodes(body)) {
    const who = owner || 'module';
    if (node.type === 'Property') {
      const name = keyName(node.key, node.computed);
      if (name === 'motion')
        found.push(`${where(who, above, 'motion')} = ${literalText(node.value)}`);
      else if (name === null && holdsParameters(above, stories.has(who)))
        found.push(`computed key in ${who}`);
    }
    if (node.type === 'AssignmentExpression' && isNode(node.left)) {
      const left = node.left;
      if (left.type === 'MemberExpression') {
        const name = keyName(left.property, left.computed);
        if (name === 'motion') found.push(`assigns ${who}…motion = ${literalText(node.right)}`);
        else if (name === null && isParameters(left.object))
          found.push(`computed assignment in ${who}`);
      }
    }
    if (node.type === 'Identifier' && node.name === 'Flow' && owner !== 'Flow')
      found.push(`reuses Flow in ${who}`);
    if (node.type === 'ImportDeclaration' && /animated-bg\.stories/.test(literalText(node.source)))
      found.push('imports the Flow stories');
  }
  return found;
}

it('allows browser and app motion only when a story explicitly opts in', () => {
  expect(motionSettings(undefined)).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('reduced')).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('allowed')).toEqual({ media: 'no-preference', global: 'off' });
});

it('emulates forced colours only for a story that asks for them', () => {
  const plain = { reducedMotion: 'reduce', forcedColors: 'none' };
  expect(storyMedia()).toEqual({ media: plain, global: 'on' });
  expect(storyMedia({ forcedColors: 'none' })).toEqual({ media: plain, global: 'on' });
  expect(storyMedia({ forcedColors: 'active' })).toEqual({
    media: { reducedMotion: 'reduce', forcedColors: 'active' },
    global: 'on',
  });
  expect(storyMedia({ motion: 'allowed' })).toEqual({
    media: { reducedMotion: 'no-preference', forcedColors: 'none' },
    global: 'off',
  });
});

it('reserves the render motion opt-in for the Flow background story, which takes it', () => {
  const root = resolve('storybook');
  const files = [
    ...['.ts', '.tsx'].flatMap((suffix) =>
      ['stories', 'fixtures', 'lib', 'host', 'composition', 'docs'].flatMap((dir) =>
        sourceFiles(resolve(root, dir), suffix),
      ),
    ),
    resolve(root, 'preview.tsx'),
  ];
  const optIns = files.flatMap((file) =>
    motionOptIns(readFileSync(file, 'utf8'), file).map(
      (what) => `${relative(root, file).replaceAll('\\', '/')} ${what}`,
    ),
  );
  expect(optIns).toEqual([
    'stories/components/animated-bg.stories.tsx Flow.parameters.motion = "allowed"',
  ]);
});

it.each([
  [
    'a double-quoted key',
    `export const A = { parameters: { "motion": "allowed" } };`,
    ['A.parameters.motion = "allowed"'],
  ],
  [
    'a value held in a constant',
    `export const A = { parameters: { motion: MODE } };`,
    ['A.parameters.motion = <not a literal>'],
  ],
  [
    'a shorthand',
    `export const A = { parameters: { motion } };`,
    ['A.parameters.motion = <not a literal>'],
  ],
  [
    'a template value',
    'export const A = { parameters: { motion: `allowed` } };',
    ['A.parameters.motion = <not a literal>'],
  ],
  ['an assignment', `A.parameters.motion = 'allowed';`, ['assigns module…motion = "allowed"']],
  [
    'a computed key',
    `export const A = { parameters: { [KEY]: 'allowed' } };`,
    ['computed key in A'],
  ],
  [
    'a computed story key',
    `export const A = { [PARAMS]: { motion: 'reduced' } };`,
    ['computed key in A', 'A.[computed].motion = "reduced"'],
  ],
  ['a computed assignment', `A.parameters[KEY] = 'allowed';`, ['computed assignment in module']],
  ['a story spread from Flow', `export const A = { ...Flow };`, ['reuses Flow in A']],
  [
    'a meta opt-in every story inherits',
    `const meta = { parameters: { motion: 'allowed' } };`,
    ['meta.parameters.motion = "allowed"'],
  ],
  [
    'a default export opt-in',
    `export default { parameters: { motion: 'allowed' } };`,
    ['default.parameters.motion = "allowed"'],
  ],
  [
    'Flow turning motion off',
    `export const Flow = { parameters: { motion: 'disabled' } };`,
    ['Flow.parameters.motion = "disabled"'],
  ],
  [
    'Flow setting it outside its parameters',
    `export const Flow = { args: { motion: 'allowed' } };`,
    ['Flow.args.motion = "allowed"'],
  ],
  [
    'Flow setting it inside code',
    `export const Flow = { play: () => ({ motion: 'allowed' }) };`,
    ['Flow…motion = "allowed"'],
  ],
])('reads an opt-in written as %s', (_, source, found) => {
  expect(motionOptIns(source, 'a.tsx')).toEqual(found);
});
