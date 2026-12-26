import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync('packages/client/styles.css', 'utf8');

it('paints a page with no background of its own on white, whatever the theme', () => {
  const rule = /\.htmlview__frame \{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toContain('background: #fff;');
  expect(rule).toContain('color-scheme: light;');
});
