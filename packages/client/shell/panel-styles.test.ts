import { expect, it } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';

const CSS = readStyles().replace(/\/\*[\s\S]*?\*\//g, '');

/** Declarations of the top-level rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS)?.[1] ?? '';
}

// jsdom paints nothing, so what keeps these two apart from their frame is pinned at the sheet.
it('paints white behind a web page only, never behind a message in its place', () => {
  expect(rule('.webview__frame')).toContain('background: #fff;');
  expect(rule('.webview__body')).not.toContain('background');
});

it('gives the delivery lines under Messages the panel’s padding', () => {
  expect(rule('.mcpmsg-mail')).toContain('padding: 6px 15px;');
});
