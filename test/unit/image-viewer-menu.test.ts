import { describe, expect, it, vi } from 'vitest';
import { buildImageViewerMenu } from '../../webview/image-viewer-menu';

function actions() {
  return { copyImage: vi.fn(), copyPath: vi.fn(), copyName: vi.fn(), reveal: vi.fn() };
}

describe('buildImageViewerMenu', () => {
  it('puts the image first and groups file references below it', () => {
    const all = actions();
    const items = buildImageViewerMenu('linux', all);
    expect(items.map((item) => item.label)).toEqual([
      'Copy image',
      'Copy path',
      'Copy name',
      'Show in Files',
    ]);
    expect(items.map((item) => !!item.separatorBefore)).toEqual([false, true, false, false]);
    for (const item of items) item.onClick();
    for (const action of Object.values(all)) expect(action).toHaveBeenCalledOnce();
  });

  it('uses the desktop reveal label or omits reveal for a linked file', () => {
    const { reveal, ...copies } = actions();
    expect(buildImageViewerMenu('darwin', { ...copies, reveal }).at(-1)?.label).toBe(
      'Reveal in Finder',
    );
    expect(buildImageViewerMenu('linux', copies).map((item) => item.label)).toEqual([
      'Copy image',
      'Copy path',
      'Copy name',
    ]);
  });
});
