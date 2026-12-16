import { expect, it } from 'vitest';
import { buildMarkdownMenuItems, type MarkdownMenuContext } from '../../webview/markdown-menu';

it('offers editing actions only on a writable page', () => {
  const context: MarkdownMenuContext = { hasSelection: true, editable: true };
  expect(buildMarkdownMenuItems(context).map((item) => item.action)).toEqual([
    'cut',
    'copy',
    'paste',
    'pastePlain',
    'selectAll',
  ]);
  expect(buildMarkdownMenuItems({ ...context, hasSelection: false })[0].disabled).toBe(true);
  expect(buildMarkdownMenuItems({ hasSelection: true }).map((item) => item.action)).toEqual([
    'copy',
    'selectAll',
  ]);
});
