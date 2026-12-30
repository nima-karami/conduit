import { describe, expect, it } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';

const CSS = readStyles().replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Bodies of every top-level-or-nested rule whose selector list is exactly `selector`. */
const bodiesOf = (css: string, selector: string) =>
  [...css.matchAll(/([^{};}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].trim() === selector)
    .map((m) => m[2]);

describe('tree chevron stylesheet', () => {
  it('the old row chevron rules are deleted', () => {
    expect(CSS).not.toContain('filerow__chev');
  });

  it('.treechev rotates 90deg when open and snaps under reduced motion', () => {
    expect(bodiesOf(CSS, '.treechev--open').join('')).toMatch(/transform:\s*rotate\(90deg\)/);
    const reduced = bodiesOf(
      CSS,
      ':root:is([data-motion="reduced"], [data-motion="off"]) .treechev',
    );
    expect(reduced.join('')).toMatch(/transition:\s*none/);
  });
});

describe('tree header stylesheet', () => {
  it('old header chevron, tag and home-fill rules are deleted', () => {
    for (const gone of [
      'files__bar-chev',
      'repo-head__chev',
      'files__tag',
      '.repo-head--home',
      '.repo-head--active .repo-head__sub',
    ]) {
      expect(CSS, gone).not.toContain(gone);
    }
  });

  it('.files__bar no longer justifies its content', () => {
    const bodies = bodiesOf(CSS, '.files__bar');
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.join('')).not.toContain('justify-content');
  });

  it('a folder heading is ruled off and named in the interface font', () => {
    for (const heading of ['.files__bar', '.repo-head']) {
      expect(bodiesOf(CSS, heading).join(''), heading).toContain(
        'border-bottom: 1px solid var(--border)',
      );
    }
    for (const name of ['.files__root-name', '.repo-head__name']) {
      const body = bodiesOf(CSS, name).join('');
      expect(body, name).toContain('font-family: var(--font-ui)');
      expect(body, name).toContain('font-weight: 600');
    }
  });
});
