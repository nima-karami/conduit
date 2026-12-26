import { describe, expect, it } from 'vitest';
import { CSS } from '../../../test/helpers/theme-color';

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
  const rule = new RegExp(`^${escaped} \\{([^}]*)\\}`, 'm').exec(CSS);
  if (!rule) throw new Error(`no ${selector} rule in styles.css`);
  return rule[1];
}

// sidebar-agent-tree spec §7: the footer floats one --gutter below the center content like any
// other surface.
describe('center footer seam', () => {
  it('the center column spaces pane and footer by the shell gutter', () => {
    expect(ruleBody('.centercol')).toMatch(/gap:\s*var\(--gutter\);/);
  });

  it('the center surfaces above draw no bottom edge of their own', () => {
    for (const sel of ['.termwrap', '.centerpane', '.editor-group__body']) {
      expect(ruleBody(sel)).not.toMatch(/border(-bottom)?:/);
    }
  });
});
