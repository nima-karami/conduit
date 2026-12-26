import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FILES = [
  'html/html-viewer.tsx',
  'markdown/markdown-viewer.tsx',
  'markdown/md-editor-views.tsx',
  'images/image-stage.tsx',
  'pdf/pdf-viewer.tsx',
  'diagrams/mermaid-diagram.tsx',
  'diagrams/mermaid-zoom-overlay.tsx',
  'web/web-view.tsx',
];

/** The opening tags of a file's icon buttons, braces skipped so an arrow function's `>` is not an end. */
function iconButtons(source: string): string[] {
  return source
    .split('<button')
    .slice(1)
    .map((tail) => {
      let depth = 0;
      for (let i = 0; i < tail.length; i++) {
        if (tail[i] === '{') depth++;
        else if (tail[i] === '}') depth--;
        else if (tail[i] === '>' && depth === 0) return tail.slice(0, i);
      }
      return tail;
    })
    .filter((tag) => /\biconbtn\b/.test(tag));
}

describe('viewer icon buttons', () => {
  it.each(FILES)('each one in %s has a tooltip', (file) => {
    const buttons = iconButtons(readFileSync(join(__dirname, file), 'utf8'));
    expect(buttons.length).toBeGreaterThan(0);
    for (const tag of buttons) {
      // A title is also the accessible name where no aria-label says otherwise.
      expect(tag).toMatch(/\btitle=/);
    }
  });
});
