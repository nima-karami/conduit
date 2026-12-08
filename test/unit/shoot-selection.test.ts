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
