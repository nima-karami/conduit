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
  const lines =
    'export default (\n  () => <main />\n);\nexport function Later() { return <div />; }';
  const marked = markComponents(lines, '/repo/webview/demo.tsx', 'webview/demo.tsx');
  expect(marked?.split('\n').findIndex((line) => line.includes('function Later'))).toBe(3);
});

it('subscribes only to the current story, restores an outline and resets list deduplication when closed', async () => {
  const { createCompositionSubscription } = await import(
    '../../storybook/composition/subscription'
  );
  const state = createCompositionSubscription();
  state.update('main', { storyId: 'other', active: true, id: 'wrong' });
  expect(state.isActive('main')).toBe(false);
  state.update('main', { storyId: 'main', active: true, id: 'AgentRow' });
  expect(state.isActive('main')).toBe(true);
  expect(state.outline('main')).toBe('AgentRow');
  expect(state.changed('main', [])).toBe(true);
  expect(state.changed('main', [])).toBe(false);
  state.update('main', { storyId: 'other', active: true, id: 'wrong' });
  expect(state.isActive('main')).toBe(true);
  expect(state.outline('main')).toBe('AgentRow');
  expect(state.changed('main', [])).toBe(false);
  state.update('main', { storyId: 'main', active: false, id: 'AgentRow' });
  expect(state.isActive('main')).toBe(false);
  expect(state.outline('main')).toBeNull();
  expect(state.changed('main', [])).toBe(false);
  state.update('main', { storyId: 'main', active: true, id: 'AgentRow' });
  expect(state.changed('main', [])).toBe(true);
});

it('preserves the line of a default export expression on the line after export default', async () => {
  const { markComponents } = await import('../../storybook/plugins/component-marks');
  const { parseSource } = await import('../../storybook/checks/components.mjs');
  const file = '/repo/webview/demo.tsx';
  const source = 'export default\n  () => <main />;\nexport function Later() { return <div />; }';
  const transformed = markComponents(source, file, 'webview/demo.tsx');
  expect(transformed?.split('\n')[1]).toContain('() => <main />');
  expect(transformed?.split('\n')[2]).toContain('function Later');
  expect(() => parseSource(transformed ?? '', file)).not.toThrow();
});
