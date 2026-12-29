import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../packages/client');
const OWNER = /^components\/divider(-drag)?(\.test)?\.(tsx?|css)$/;

const sources = readdirSync(ROOT, { recursive: true, encoding: 'utf8' })
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => /\.(tsx?|css)$/.test(path) && !/\.test\.tsx?$/.test(path))
  .filter((path) => !path.includes('node_modules/') && !OWNER.test(path));

/** A `role="separator"` element that takes the pointer or the focus is one that drags. */
const draggingSeparator = (text: string) =>
  [...text.matchAll(/<\w[^<>]*?role=(?:"separator"|\{'separator'\})(?:[^<>]|=>)*?\/?>/g)].some(
    ([element]) => /\bon(Pointer|Mouse|Drag|KeyDown)\w*=|\btabIndex=/.test(element),
  );

const RESIZE = /\b(col|row)-resize\b/;

describe('only components/divider drags an edge', () => {
  it('finds what it is looking for', () => {
    expect(RESIZE.test('cursor: col-resize;')).toBe(true);
    expect(draggingSeparator('<div role="separator" onPointerDown={(e) => go(e)} />')).toBe(true);
    expect(draggingSeparator('<div role="separator" className="menu__sep" />')).toBe(false);
  });

  it('has no resize cursor and no dragging separator anywhere else', () => {
    const offenders = sources.filter((path) => {
      const text = readFileSync(join(ROOT, path), 'utf8');
      return RESIZE.test(text) || draggingSeparator(text);
    });
    expect(offenders).toEqual([]);
  });
});
