import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { parseSource, sourceFiles } from '../../storybook/checks/components.mjs';
import { motionSettings } from '../../storybook/checks/render-judge.mjs';

it('allows browser and app motion only when a story explicitly opts in', () => {
  expect(motionSettings(undefined)).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('reduced')).toEqual({ media: 'reduce', global: 'on' });
  expect(motionSettings('allowed')).toEqual({ media: 'no-preference', global: 'off' });
});

it('reserves the render motion opt-in for the Flow background story', () => {
  const root = resolve('storybook/stories');
  const optIn = /\bmotion\s*:\s*['"]allowed['"]/g;
  const uses = sourceFiles(root, '.tsx').flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(optIn)].map(() => file),
  );
  const flowFile = resolve(root, 'components/animated-bg.stories.tsx');
  expect(uses).toEqual([flowFile]);

  const source = readFileSync(flowFile, 'utf8');
  const story = parseSource(source, flowFile).body.find(
    (node) =>
      node.type === 'ExportNamedDeclaration' &&
      node.declaration?.type === 'VariableDeclaration' &&
      node.declaration.declarations.some(
        ({ id }) => id.type === 'Identifier' && id.name === 'Flow',
      ),
  );
  expect(story).toBeDefined();
  expect(source.slice(story?.start, story?.end)).toMatch(/\bmotion\s*:\s*['"]allowed['"]/);
});
