import { expect, test } from 'vitest';
import { readSkillMeta } from '../../src/library/skill-meta';

test('reads quoted and folded YAML scalars', () => {
  expect(
    readSkillMeta(
      '---\nname: "Two words"\ndescription: >-\n  First line\n  second line\n---\nbody',
    ),
  ).toEqual({
    name: 'Two words',
    description: 'First line second line',
  });
  expect(readSkillMeta('---\nname: [a, b]\n---')).toEqual({});
  expect(readSkillMeta('---\nname: [\n---')).toEqual({});
});
