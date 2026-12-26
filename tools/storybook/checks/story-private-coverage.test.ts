import { expect, it } from 'vitest';
import { unseenPrivateComponents } from './render-judge.mjs';

it('finds absent private components across visits without requiring exported components', () => {
  const components = [
    { id: 'packages/client/parent.tsx#First', exported: false },
    { id: 'packages/client/parent.tsx#Second', exported: false },
    { id: 'packages/client/parent.tsx#Unseen', exported: false },
    { id: 'packages/client/parent.tsx#Parent', exported: true },
  ];
  const visits = [
    ['packages/client/parent.tsx#First'],
    ['packages/client/parent.tsx#First', 'packages/client/parent.tsx#Second'],
    [],
  ];

  expect(unseenPrivateComponents(components, visits)).toEqual([
    'packages/client/parent.tsx#Unseen',
  ]);
});
