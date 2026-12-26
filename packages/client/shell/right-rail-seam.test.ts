import { describe, expect, it } from 'vitest';
import { CSS } from '../../../test/helpers/theme-color';

// The owner has asked for this more than once: no line between the right rail and its panel.
const SEAM = /\.right-(rail|card)(?![\w-])|\.rightpane(?![\w-])/;
const DRAWS_A_LINE = /(^|;)\s*(border(?!-(radius|collapse|spacing))[\w-]*|outline|box-shadow)\s*:/;

function rules(css: string): { selector: string; body: string }[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    body: m[2],
  }));
}

/** Only the box the selector lands on: a row inside the panel may have edges of its own. */
const targetsSeam = (selector: string) =>
  selector.split(/,(?![^(]*\))/).some((one) =>
    SEAM.test(
      one
        .trim()
        .replace(/\([^()]*(\([^()]*\))?[^()]*\)/g, '')
        .split(/[\s>+~]+/)
        .at(-1) ?? '',
    ),
  );

describe('right rail seam', () => {
  it('draws no line on the rail, its card or the panel, open or closed', () => {
    const seam = rules(CSS).filter((r) => targetsSeam(r.selector));
    expect(seam.map((r) => r.selector)).toContain('.right-rail');
    const lined = seam.filter((r) =>
      r.body
        .split(';')
        .filter((d) => !/:\s*(none|0)\s*$/.test(d))
        .some((d) => DRAWS_A_LINE.test(d)),
    );
    expect(lined.map((r) => r.selector)).toEqual([]);
  });

  it('would catch the rule that drew it before', () => {
    const before = '.right-card[data-edge="right"]:has(> .rightpane:not([inert])) > .right-rail';
    expect(targetsSeam(before)).toBe(true);
    expect(DRAWS_A_LINE.test('\n  border-inline-end: 1px solid var(--border);\n')).toBe(true);
  });
});
