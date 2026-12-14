import { describe, expect, it } from 'vitest';
import { selectScenes } from '../e2e/visual/shoot-selection.mjs';

const standardScenes = ['empty', 'workspace'];

describe('screenshot scene selection', () => {
  it('requires an explicit Links scene on Linux', () => {
    expect(() => selectScenes([], 'linux', standardScenes)).toThrow('npm run shots -- links-');
    expect(() => selectScenes(['workspace'], 'linux', standardScenes)).toThrow(
      'npm run shots -- links-',
    );
  });

  it('defaults to the full standard set on Windows', () => {
    expect(selectScenes([], 'win32', standardScenes).scenes).toEqual(standardScenes);
    expect(() => selectScenes(['typo'], 'win32', standardScenes)).toThrow('Unknown scene: typo');
    expect(() => selectScenes([], 'win32', [])).toThrow('No scenes selected');
  });

  it('keeps Links-only selections and requires Linux for offline scenes', () => {
    expect(selectScenes(['links-all'], 'linux', standardScenes)).toEqual({
      scenes: [],
      links: ['links-all'],
      withOffline: true,
    });
    expect(() => selectScenes(['links-all'], 'win32', standardScenes)).toThrow('require Linux');
  });
});

it('allows only explicitly opted-in portable scenes on Linux', () => {
  const portable = [...standardScenes, 'sidebar-session-tree', 'image-diff'];
  const selected = ['sidebar-session-tree', 'image-diff'];
  expect(selectScenes(selected, 'linux', portable).scenes).toEqual(selected);
  expect(() => selectScenes(['sidebar-session-tree', 'workspace'], 'linux', portable)).toThrow(
    'npm run shots -- links-',
  );
});

it('allows explicit Library captures on Linux', () => {
  const library = ['settings-library', 'settings-library-preview', 'settings-library-warning'];
  expect(selectScenes(library, 'linux', [...standardScenes, ...library]).scenes).toEqual(library);
  expect(() =>
    selectScenes([...library, 'workspace'], 'linux', [...standardScenes, ...library]),
  ).toThrow('headless captures');
});

it('allows the explicit Library role drawer capture on Linux', () => {
  const scene = 'settings-mcp-roles-library';
  expect(selectScenes([scene], 'linux', [...standardScenes, scene]).scenes).toEqual([scene]);
});
