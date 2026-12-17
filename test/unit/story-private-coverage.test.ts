import { expect, it } from 'vitest';
import { unseenPrivateComponents } from '../../storybook/checks/render-judge.mjs';

it('finds absent private components across visits without requiring exported components', () => {
  const components = [
    { id: 'webview/parent.tsx#First', exported: false },
    { id: 'webview/parent.tsx#Second', exported: false },
    { id: 'webview/parent.tsx#Unseen', exported: false },
    { id: 'webview/parent.tsx#Parent', exported: true },
  ];
  const visits = [
    ['webview/parent.tsx#First'],
    ['webview/parent.tsx#First', 'webview/parent.tsx#Second'],
    [],
  ];

  expect(unseenPrivateComponents(components, visits)).toEqual(['webview/parent.tsx#Unseen']);
});
