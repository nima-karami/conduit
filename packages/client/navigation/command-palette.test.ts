// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';
import { CommandPalette, type PaletteEntry } from './command-palette';
import { NO_SEARCH } from './palette-search.testing';

const entry = (id: string, title: string, keywords?: string[]): PaletteEntry => ({
  id,
  title,
  group: 'Commands',
  keywords,
  run: () => {},
});

describe('palette badge', () => {
  it('badgeTitle renders as the badge title attribute', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView = () => {};
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const items: PaletteEntry[] = [
      {
        id: 'file:/w/ci/lib/util.ts',
        title: 'lib/util.ts',
        group: 'Files',
        badge: 'ci-image',
        badgeTone: 'neutral',
        badgeTitle: '/w/ci',
        run: () => {},
      },
      { id: 'file:/w/h/a.ts', title: 'a.ts', group: 'Files', badge: 'rmb', run: () => {} },
    ];
    await act(async () =>
      root.render(
        createElement(CommandPalette, {
          search: NO_SEARCH,
          items,
          initialQuery: 'u',
          onClose: () => {},
        }),
      ),
    );
    const badges = [...document.querySelectorAll('.palette__badge')];
    expect(badges.map((b) => [b.textContent, b.getAttribute('title')])).toEqual([
      ['ci-image', '/w/ci'],
    ]);
    await act(async () => root.unmount());
    // initialQuery is read once per mount, so the untitled badge gets its own palette.
    const root2 = createRoot(host);
    await act(async () =>
      root2.render(
        createElement(CommandPalette, {
          search: NO_SEARCH,
          items,
          initialQuery: 'a.ts',
          onClose: () => {},
        }),
      ),
    );
    const plain = document.querySelector('.palette__badge');
    expect(plain?.textContent).toBe('rmb');
    expect(plain?.hasAttribute('title')).toBe(false);
    await act(async () => root2.unmount());
    host.remove();
  });
});

describe('palette match highlight', () => {
  it('marks matched characters with the class the stylesheet styles', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView = () => {};
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(CommandPalette, {
          search: NO_SEARCH,
          items: [entry('a', 'Open settings')],
          initialQuery: 'set',
          onClose: () => {},
        }),
      ),
    );
    const hl = [...document.querySelectorAll('.palette__hl')].map((b) => b.textContent).join('');
    expect(hl).toBe('set');
    const css = readStyles();
    expect(css).toMatch(/\n\.palette__hl \{/);
    await act(async () => root.unmount());
    host.remove();
  });
});

describe('palette path title', () => {
  const renderPath = async (title: string, query: string) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView = () => {};
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(CommandPalette, {
          search: NO_SEARCH,
          items: [{ ...entry('f', title), group: 'Files', titleIsPath: true }],
          initialQuery: query,
          onClose: () => {},
        }),
      ),
    );
    const hl = (sel: string) =>
      [...document.querySelectorAll(`${sel} .palette__hl`)].map((b) => b.textContent);
    const text = (sel: string) => document.querySelector(sel)?.textContent ?? null;
    const out = {
      dir: text('.palette__dir'),
      name: text('.palette__name'),
      whole: text('.palette__title--path'),
      dirHl: hl('.palette__dir'),
      nameHl: hl('.palette__name'),
      allHl: hl('.palette__title--path'),
    };
    await act(async () => root.unmount());
    host.remove();
    return out;
  };

  it('splits at the last slash and highlights each part at its own characters', async () => {
    const r = await renderPath('src/app/main.ts', 'sam');
    expect([r.dir, r.name]).toEqual(['src/app', '/main.ts']);
    expect(r.dirHl).toEqual(['s', 'a']);
    expect(r.nameHl).toEqual(['m']);
  });

  it('renders a title with no directory part whole', async () => {
    for (const title of ['README.md', '/README.md']) {
      const r = await renderPath(title, 'rd');
      expect(r.dir).toBeNull();
      expect(r.whole).toBe(title);
      expect(r.allHl).toEqual(['R', 'D']);
    }
  });

  it('highlights the right characters after an astral one', async () => {
    const r = await renderPath('docs/😀notes.md', 'dn');
    expect([r.dir, r.name]).toEqual(['docs', '/😀notes.md']);
    expect(r.dirHl).toEqual(['d']);
    expect(r.nameHl).toEqual(['n']);
  });
});

it('cycles the active recent row with the configured Quick Open shortcut', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView = () => {};
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const recent = ['alpha.ts', 'beta.ts'].map((title) => ({
    ...entry(title, title),
    group: 'Recent',
  }));
  try {
    await act(async () =>
      root.render(
        createElement(CommandPalette, {
          search: NO_SEARCH,
          items: [],
          recentItems: recent,
          quickOpenCombo: 'Alt+F8',
          onClose: () => {},
        }),
      ),
    );
    const input = document.querySelector('.palette__input');
    expect(input).not.toBeNull();
    const repeat = () =>
      input?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'F8',
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    const selected = () => document.querySelector('.palette [data-active="true"]')?.textContent;
    expect(selected()).toBe('Agents@');
    // The first recent document is the open one, so the first press goes past it.
    await act(async () => {
      repeat();
    });
    expect(selected()).toContain('beta.ts');
    await act(async () => {
      repeat();
    });
    expect(selected()).toContain('alpha.ts');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
