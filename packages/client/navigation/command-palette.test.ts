// @vitest-environment jsdom

import { fuzzyScore } from '@conduit/workspace/workbench/fuzzy';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';
import { CommandPalette, type PaletteEntry, rankEntries } from './command-palette';

const entry = (id: string, title: string, keywords?: string[]): PaletteEntry => ({
  id,
  title,
  group: 'Commands',
  keywords,
  run: () => {},
});

const ids = (rows: PaletteEntry[]) => rows.map((r) => r.id);

describe('rankEntries', () => {
  it('finds an entry by a keyword that is not a subsequence of its title', () => {
    const timed = entry('cmd:timedMessage', 'Send timed message…', ['interval', 'schedule']);
    expect(fuzzyScore('interval', timed.title)).toBeNull();
    expect(ids(rankEntries([entry('cmd:new', 'New session'), timed], 'interval'))).toEqual([
      'cmd:timedMessage',
    ]);
  });

  it('ranks a title match above a keyword match with a higher raw score', () => {
    // The keyword is an exact hit (big score) while the title is only a weak scattered
    // subsequence — the tier, not the score, has to decide.
    const kwOnly = entry('kw', 'Send timed message…', ['diff']);
    const titled = entry('title', 'Undiffuse the aggregate reporting pipeline');
    const kwScore = fuzzyScore('diff', 'diff')?.score ?? 0;
    const titleScore = fuzzyScore('diff', titled.title)?.score ?? 0;
    expect(titleScore).toBeLessThan(kwScore);
    expect(ids(rankEntries([kwOnly, titled], 'diff'))).toEqual(['title', 'kw']);
  });

  it('drops entries matching neither title nor keywords', () => {
    const rows = rankEntries(
      [entry('a', 'New session', ['create']), entry('b', 'Save All')],
      'zzqq',
    );
    expect(rows).toEqual([]);
  });

  it('ranks keyword-only matches among themselves by fuzzy score', () => {
    // 'timer' is exact on one, a scattered subsequence on the other.
    const exact = entry('exact', 'Alpha', ['timer']);
    const loose = entry('loose', 'Beta', ['optimizer']);
    expect(fuzzyScore('timer', 'optimizer')).not.toBeNull();
    expect(ids(rankEntries([loose, exact], 'timer'))).toEqual(['exact', 'loose']);
  });

  it('returns every entry, in source order, for an empty term', () => {
    const rows = [entry('a', 'New session', ['create']), entry('b', 'Save All'), entry('c', 'Zzz')];
    expect(ids(rankEntries(rows, ''))).toEqual(['a', 'b', 'c']);
  });

  it.each([
    ['portfolio', 'session:dev', 'Portfolio dev', 'Sessions'],
    ['codex', 'agent:codex', 'Codex CLI', 'Agents'],
    ['hero', 'file:/p/components/Hero.tsx', 'components/Hero.tsx', 'Files'],
  ])('finds %s in the quick-open entries', (query, id, title, group) => {
    const items: PaletteEntry[] = [
      { ...entry('session:dev', 'Portfolio dev'), group: 'Sessions' },
      { ...entry('agent:codex', 'Codex CLI'), group: 'Agents' },
      { ...entry('file:/p/components/Hero.tsx', 'components/Hero.tsx'), group: 'Files' },
    ];
    expect(rankEntries(items, query)).toEqual([expect.objectContaining({ id, title, group })]);
  });

  it('treats a missing keywords array as no keywords', () => {
    expect(rankEntries([entry('a', 'New session')], 'interval')).toEqual([]);
  });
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
          items,
          placeholder: 'x',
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
          items,
          placeholder: 'x',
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
          items: [entry('a', 'Open settings')],
          placeholder: 'x',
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
          items: [{ ...entry('f', title), group: 'Files', titleIsPath: true }],
          placeholder: 'x',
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
          items: [],
          recentItems: recent,
          quickOpenCombo: 'Alt+F8',
          placeholder: 'Find',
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
    expect(selected()).toContain('alpha.ts');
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
