import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The design draws none of these at rest. Hidden must stay focusable, and focus (or a device with
// no pointer) must bring each one back.
const css = readFileSync(join(__dirname, '../styles.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selector: selector.trim(),
  body,
}));

const QUIET: Array<[control: string, reveal: RegExp]> = [
  ['.review__tools > .iconbtn', /\.review__head:focus-within [^{]*\.review__tools/],
  ['.review__scope', /\.review__head:focus-within [^{]*\.review__scope/],
  ['.review__actionbar', /\.review:is\(:hover, :focus-within\) \.review__actionbar/],
  ['.rcard__reviewed', /\.rcard__head:is\(:hover, :focus-within\) [^{]*\.rcard__reviewed/],
  ['.rcard__open', /\.rcard__head:is\(:hover, :focus-within\) [^{]*\.rcard__open/],
  ['.rcard__sbs', /\.rcard__head:is\(:hover, :focus-within\) [^{]*\.rcard__sbs/],
  ['.rhunk__acts', /\.rhunk:is\(:hover, :focus-within\) [^{]*\.rhunk__acts/],
];

describe('Review controls hidden at rest', () => {
  it.each(QUIET)(
    '%s is transparent, and comes back for the keyboard and for touch',
    (control, reveal) => {
      const own = rules.filter((r) => r.selector.split(',').some((s) => s.trim() === control));
      const hidden = own.filter((r) => /opacity: 0;/.test(r.body));
      expect(hidden.length).toBeGreaterThan(0);
      // `display: none` is left to the narrow-head query; `visibility` would take the focus stop away.
      for (const rule of own) expect(rule.body).not.toMatch(/visibility: hidden/);
      expect(css).toMatch(reveal);
      const touch = css.split('@media (hover: none)').slice(1);
      expect(
        touch.some((block) => block.slice(0, block.indexOf('opacity: 1;')).includes(control)),
      ).toBe(true);
    },
  );
});
