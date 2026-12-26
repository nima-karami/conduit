// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDTO } from '../../workspace/protocol';
import { SettingsProvider } from '../settings/settings';
import {
  acquireReviewListState,
  adoptReviewSource,
  mergeReviewViewState,
} from '../view-state-store';
import { getReviewNav } from './review-nav-store';
import { setNoteTarget } from './review-note-target';
import { reviewViewKey } from './review-repos';
import { reviewSourceKey } from './review-scope';
import { ReviewView } from './review-view';

let root: Root | null;
let host: HTMLDivElement;
let nextId = 0;
let width: number;
let cardHeight: number;
let observers: Array<{ target: Element; report: () => void }>;
const changes: ChangeDTO[] = Array.from({ length: 20 }, (_, i) => ({
  path: `f${i.toString().padStart(2, '0')}.txt`,
  added: 1,
  removed: 0,
  kind: 'M',
  staged: false,
}));
const source = { kind: 'working' } as const;

beforeEach(() => {
  width = 225;
  cardHeight = 179;
  observers = [];
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setNoteTarget({ root: '/outside', path: 'absent.txt', line: 1, noteId: 'reset' });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      private report = () => this.callback([], this as unknown as ResizeObserver);
      observe(target: Element) {
        observers.push({ target, report: this.report });
      }
      disconnect() {
        observers = observers.filter((observer) => observer.report !== this.report);
      }
      unobserve() {}
    },
  );
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => cardHeight);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount({ reveal = false, loaded = [] as string[] } = {}) {
  const id = `review-scroll-ownership-${nextId++}`;
  adoptReviewSource(id, reviewViewKey(reviewSourceKey(source), '/repo'));
  const memory = acquireReviewListState(id);
  memory.measuredByWidth.set(225, new Map(changes.map((change) => [`/repo/${change.path}`, 200])));
  memory.measuredByWidth.set(524, new Map(changes.map((change) => [`/repo/${change.path}`, 100])));
  mergeReviewViewState(id, { anchor: { topPath: '/repo/f10.txt', offset: 8 } });
  if (reveal) {
    setNoteTarget({ root: '/repo', path: 'f15.txt', line: 1, noteId: id });
  }
  act(() => {
    root?.render(
      <SettingsProvider>
        <ReviewView
          reviewRepos={[{ root: '/repo', name: '.', folder: '/repo', tag: 'home' }]}
          repoChanges={[
            { root: '/repo', name: '.', tag: 'home', changes, lines: true, refreshedAt: 1 },
          ]}
          repoGit={undefined}
          fallbackRoot="/repo"
          home="/repo"
          diffs={new Map(loaded.map((path) => [path, { path, head: '', work: '', binary: true }]))}
          onRequestDiff={() => {}}
          onJumpToHunk={() => {}}
          onClose={() => {}}
          source={source}
          viewStateId={id}
          onSetSource={() => {}}
          onOpenCompare={() => {}}
          paneTab="changes"
          explorerCollapsed={false}
          onTogglePanel={() => {}}
          onShowChanges={() => {}}
        />
      </SettingsProvider>,
    );
  });
  const scroller = host.querySelector<HTMLElement>('.review__scroll');
  if (!scroller) throw new Error('Review scroller missing');
  return scroller;
}

describe('Review scroll ownership on mount', () => {
  it('keeps the saved scroll at the same width after card layout effects', () => {
    expect(mount().scrollTop).toBe(2008);
  });

  it('keeps the restored scroll when cards see the first real width before the parent', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValueOnce(0)
      .mockReturnValue(225);
    expect(mount().scrollTop).toBe(2008);
  });

  it('lets a note reveal on mount supersede the saved scroll', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockReturnValueOnce(0)
      .mockReturnValue(225);
    expect(mount({ reveal: true }).scrollTop).toBe(3000);
  });

  it('keeps the file on top when its card is shorter at the new width', () => {
    const scroller = mount({ loaded: ['/repo/f10.txt'] });
    act(() => {
      scroller.scrollTop = 2150;
      scroller.dispatchEvent(new Event('scroll'));
    });
    width = 524;
    cardHeight = 79;
    const cardObserver = observers.find((observer) => observer.target.matches('.rcard'));
    if (!cardObserver) throw new Error('Card measurement observer missing');
    act(() => cardObserver.report());
    // f10 starts at 1000 in the 100px slots of this width.
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(1000);
    expect(scroller.scrollTop).toBeLessThan(1100);
  });

  it('reanchors a child-first real resize and restores the exact scroll on a width round trip', () => {
    const scroller = mount();
    expect(scroller.scrollTop).toBe(2008);
    const resize = (nextWidth: number, nextCardHeight: number) => {
      width = nextWidth;
      cardHeight = nextCardHeight;
      const cardObserver = observers.find((observer) => observer.target.matches('.rcard'));
      if (!cardObserver) throw new Error('Card measurement observer missing');
      act(() => cardObserver.report());
    };
    resize(524, 79);
    expect(scroller.scrollTop).toBe(1008);
    resize(225, 179);
    expect(scroller.scrollTop).toBe(2008);
  });
});

describe('Review navigator scroll ownership', () => {
  function pickFile(index: number) {
    const navigator = getReviewNav();
    if (!navigator) throw new Error('Review navigator missing');
    act(() => navigator.onPick(navigator.files[index]));
  }

  function growPreviousCard() {
    const observer = observers.find(({ target }) => target.matches('.rcard[data-path="f09.txt"]'));
    if (!observer) throw new Error('Previous card measurement observer missing');
    cardHeight = 379;
    act(() => observer.report());
  }

  it.each([
    { source: 'navigator', jump: () => pickFile(10) },
    {
      source: 'note glyph',
      jump: () =>
        act(() => setNoteTarget({ root: '/repo', path: 'f10.txt', line: 1, noteId: 'clamped' })),
    },
  ])('keeps the file anchored after a clamped jump from the $source', ({ jump }) => {
    const scroller = mount();
    let limit = 1950;
    let scrollTop = scroller.scrollTop;
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => limit + scroller.clientHeight },
      scrollTop: {
        get: () => scrollTop,
        set: (next: number) => {
          scrollTop = Math.min(next, limit);
        },
      },
    });

    jump();
    expect(scroller.scrollTop).toBe(1950);
    limit = 3000;
    growPreviousCard();
    expect(scroller.scrollTop).toBe(2200);
  });

  it('yields to a manual scroll while earlier cards are still measuring', () => {
    const scroller = mount();
    pickFile(10);
    expect(scroller.scrollTop).toBe(2000);
    act(() => {
      scroller.scrollTop = 1920;
      scroller.dispatchEvent(new Event('scroll'));
    });

    growPreviousCard();
    expect(scroller.scrollTop).toBe(1920);
  });
});
