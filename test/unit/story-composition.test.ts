import { expect, it } from 'vitest';
import {
  compositionIds,
  filterComposition,
  visibleOutline,
} from '../../storybook/composition/model';

it('keeps an exported memo wrapper when its underlying implementation is private', () => {
  expect(compositionIds(['private'], ['exported', 'private'], new Set(['exported']))).toEqual([
    'exported',
  ]);
});

it('filters component names and orders parents before deeper components', () => {
  const items = [
    { id: '1', name: 'IconPin', depth: 5, count: 1, storyId: null },
    { id: '2', name: 'Sidebar', depth: 2, count: 1, storyId: null },
    { id: '3', name: 'IconClose', depth: 4, count: 1, storyId: null },
  ];
  expect(filterComposition(items, '').map(({ name }) => name)).toEqual([
    'Sidebar',
    'IconClose',
    'IconPin',
  ]);
  expect(filterComposition(items, ' ICON ').map(({ name }) => name)).toEqual([
    'IconClose',
    'IconPin',
  ]);
});

it('clips outline rectangles and omits wholly hidden outlines', () => {
  const clip = { left: 10, top: 10, right: 30, bottom: 30 };
  expect(visibleOutline({ left: 0, top: 0, right: 20, bottom: 20 }, clip, true, true)).toEqual({
    left: 10,
    top: 10,
    right: 20,
    bottom: 20,
  });
  expect(visibleOutline({ left: 0, top: 0, right: 5, bottom: 5 }, clip, true, true)).toBeNull();
});

it('marks aliased and anonymous default exports by their public names', async () => {
  const { markComponents } = await import('../../storybook/plugins/component-marks');
  const input =
    'function Local() { return <div />; }\nexport { Local as Public };\nexport default (() => <main />);';
  const output = markComponents(input, '/repo/webview/demo.tsx', 'webview/demo.tsx');
  expect(output).toContain('"Public": Local');
  expect(output).toMatch(/"default": __conduitComponent\d+/);
  expect(output).toMatch(/export default __conduitComponent\d+/);
});
