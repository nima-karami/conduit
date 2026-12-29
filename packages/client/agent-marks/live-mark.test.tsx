// @vitest-environment jsdom
import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMotionSettings } from '../motion/allowed';
import { LiveMark, type MarkState, ProgramMark } from './live-mark';
import { loopOf, type MarkFigure, type Pose, pose, samePose, stillPose } from './pose';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CLAUDE: ResolvedSessionIcon = { type: 'kind', kind: 'claude' };
const CODEX: ResolvedSessionIcon = { type: 'kind', kind: 'codex' };
const OTHER: ResolvedSessionIcon = { type: 'kind', kind: 'opencode' };
const figureOf = (icon: ResolvedSessionIcon): MarkFigure =>
  icon === CLAUDE ? 'claude' : icon === CODEX ? 'codex' : 'plain';
const STATES: MarkState[] = ['working', 'needs_you', 'idle', 'done', 'offline'];

let reducedQuery: { matches: boolean; listeners: Set<() => void> };
let seen: (entries: { target: Element; isIntersecting: boolean }[]) => void;
let hidden = false;
let host: HTMLDivElement;
let root: Root;

/** jsdom has no animations of its own. */
class FakeEffect {
  target: Element | null = null;
  readonly frames: Keyframe[];
  readonly timing: KeyframeAnimationOptions;
  constructor(
    from: FakeEffect | Element | null,
    frames: Keyframe[] = [],
    timing: KeyframeAnimationOptions = {},
  ) {
    const copied = from instanceof FakeEffect ? from : { frames, timing };
    this.frames = copied.frames;
    this.timing = copied.timing;
  }
}
/** What runs on each element. */
const plays = new Map<Element, Play>();
class Play {
  private began: number | null = null;
  constructor(private readonly effect: FakeEffect) {}
  get frames() {
    return this.effect.frames;
  }
  get timing() {
    return this.effect.timing;
  }
  get startTime() {
    return this.began;
  }
  /** As a browser has it, this plays an animation that is new or was paused. */
  set startTime(at: number | null) {
    this.began = at;
    if (this.effect.target) plays.set(this.effect.target, this);
  }
  pause() {
    this.began = null;
  }
  cancel() {
    if (this.effect.target) plays.delete(this.effect.target);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  hidden = false;
  reducedQuery = { matches: false, listeners: new Set() };
  window.matchMedia = (() => ({
    get matches() {
      return reducedQuery.matches;
    },
    addEventListener: (_: string, run: () => void) => reducedQuery.listeners.add(run),
    removeEventListener: (_: string, run: () => void) => reducedQuery.listeners.delete(run),
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(run: typeof seen) {
        seen = run;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
    hidden ? 'hidden' : 'visible',
  );
  plays.clear();
  vi.stubGlobal('KeyframeEffect', FakeEffect);
  vi.stubGlobal('Animation', Play);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (node: React.ReactNode) => act(() => root.render(node));
const mark = () => host.querySelector<HTMLElement>('.live-mark') as HTMLElement;
const drawn = () => host.innerHTML;
const timers = () => vi.getTimerCount();
const pass = (ms: number) => vi.advanceTimersByTime(ms);

/** Says where the sheet is at a share of a round, as a browser would work it out from the keyframes. */
function placesOf(frames: Keyframe[]): (share: number) => { x: number; y: number } {
  const stops = frames.map(({ offset, transform, easing }) => {
    const [, x, y] = /^translate\((-?[\d.]+)px,(-?[\d.]+)px\)$/.exec(String(transform)) ?? [];
    return { at: Number(offset), x: Number(x), y: Number(y), easing };
  });
  return (share) => {
    const next = stops.findIndex(({ at }) => at > share);
    const [from, to] = [stops[next - 1], stops[next]];
    const passed = (share - from.at) / (to.at - from.at);
    const steps = Number(/^steps\((\d+)\)$/.exec(from.easing ?? '')?.[1]);
    // Anything else glides, and a straight line shows that as well as the exact curve.
    const eased =
      from.easing === 'step-start' ? 1 : steps ? Math.floor(passed * steps) / steps : passed;
    return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
  };
}

/** The waits between the loop's ticks over the next `ms`. */
function waits(ms: number): number[] {
  const end = performance.now() + ms;
  const gaps: number[] = [];
  while (timers() && performance.now() < end) {
    const was = performance.now();
    vi.advanceTimersToNextTimer();
    gaps.push(performance.now() - was);
  }
  return gaps;
}

const hide = (now: boolean) => {
  hidden = now;
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('the shared loop', () => {
  it('runs one timer however many marks move', () => {
    render(
      <>
        <LiveMark icon={CLAUDE} state="working" />
        <LiveMark icon={CODEX} state="needs_you" />
        <LiveMark icon={CODEX} state="idle" />
      </>,
    );
    expect(timers()).toBe(1);
    pass(500);
    expect(timers()).toBe(1);
  });

  it('draws a mark on its way to another state at about 24 a second', () => {
    render(<LiveMark icon={CLAUDE} state="done" />);
    pass(100);
    render(<LiveMark icon={CLAUDE} state="working" />);
    const ticks = waits(400).length;
    expect(ticks).toBeGreaterThanOrEqual(9);
    expect(ticks).toBeLessThanOrEqual(11);
  });

  it('starts no timer for marks that are finished or gone', () => {
    render(
      <>
        <LiveMark icon={CLAUDE} state="done" />
        <LiveMark icon={CODEX} state="offline" />
        <LiveMark icon={OTHER} state="ended" />
      </>,
    );
    pass(100);
    expect(timers()).toBe(0);
  });

  it.each([CLAUDE, CODEX])('sleeps between an idle mark’s blinks (%o)', (icon) => {
    render(<LiveMark icon={icon} state="idle" />);
    const gaps = waits(36_000);
    expect(Math.max(...gaps)).toBeGreaterThan(10_000);
    expect(gaps.length).toBeLessThan(20);
  });

  it.each([CLAUDE, CODEX, OTHER])('settles into done and then stops (%o)', (icon) => {
    render(<LiveMark icon={icon} state="working" />);
    pass(200);
    render(<LiveMark icon={icon} state="done" />);
    expect(waits(5000).length).toBeGreaterThan(1);
    expect(timers()).toBe(0);
  });

  it('stops while no moving mark is on screen and starts again when one returns', () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    act(() => seen([{ target: mark(), isIntersecting: false }]));
    expect(timers()).toBe(0);
    act(() => seen([{ target: mark(), isIntersecting: true }]));
    expect(timers()).toBe(1);
  });

  it('stops while the window is hidden', () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    hide(true);
    expect(timers()).toBe(0);
    render(<LiveMark icon={CLAUDE} state="needs_you" />);
    expect(timers()).toBe(0);
    hide(false);
    expect(timers()).toBe(1);
  });

  it('ends when the last mark leaves', () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    render(null);
    expect(timers()).toBe(0);
    expect(reducedQuery.listeners.size).toBe(0);
  });

  it('starts no timer when the system wants reduced motion', () => {
    reducedQuery.matches = true;
    render(<LiveMark icon={CLAUDE} state="working" />);
    render(<LiveMark icon={CLAUDE} state="needs_you" />);
    expect(timers()).toBe(0);
  });

  it('stops and holds the still pose when the app setting turns motion off', async () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    pass(400);
    await act(async () => {
      setMotionSettings({ animationsEnabled: true, reduceMotion: true });
    });
    expect(timers()).toBe(0);
    const held = drawn();
    render(null);
    render(<LiveMark icon={CLAUDE} state="working" />);
    expect(drawn()).toBe(held);
    await act(async () => {
      setMotionSettings({ animationsEnabled: true, reduceMotion: false });
    });
    expect(timers()).toBe(1);
  });
});

describe('the film of a loop', () => {
  const filmOf = (within: Element) =>
    within.querySelector<HTMLElement>('.live-mark__film > i, .live-mark__body');
  const film = () => filmOf(mark());
  const playOf = (within: Element) => {
    const element = filmOf(within);
    return element ? plays.get(element) : undefined;
  };
  const play = () => playOf(mark());
  /** The moment of its loop that a film is at, in ms. */
  const momentOf = (one: Play | undefined, loop: number) =>
    (performance.now() - Number(one?.startTime ?? Number.NaN)) % (loop * 1000);
  /** How far apart two moments of a loop are, the short way round. */
  const apart = (a: number, b: number, loop: number) => {
    const by = Math.abs(a - b) % (loop * 1000);
    return Math.min(by, loop * 1000 - by);
  };
  const loops = [CLAUDE, CODEX, OTHER].flatMap((icon) =>
    (['working', 'needs_you'] as const).map((state) => ({ icon, state })),
  );

  it.each(loops)('asks nothing of the main thread ($icon.kind $state)', ({ icon, state }) => {
    render(<LiveMark icon={icon} state={state} />);
    pass(100);
    expect(play()?.timing.iterations).toBe(Number.POSITIVE_INFINITY);
    expect(timers()).toBe(0);
  });

  it.each(loops)('gives way to the drawing when the state changes ($icon.kind $state)', (one) => {
    render(<LiveMark {...one} />);
    pass(100);
    render(<LiveMark icon={one.icon} state="done" />);
    pass(100);
    expect(plays.size).toBe(0);
    pass(3000);
    expect(plays.size).toBe(0);
  });

  it.each(loops.filter(({ icon }) => icon !== OTHER))(
    'always shows one whole picture, also between two rows ($icon.kind $state)',
    ({ icon, state }) => {
      render(<LiveMark icon={icon} state={state} size={18} />);
      pass(100);
      const cell = 18 + 2 * 6;
      const sheet = /width="(\d+)" height="(\d+)"/.exec(
        decodeURIComponent(
          document.head.textContent?.split(`[data-reel="mark-${icon.kind}-${state}-18"]>i`)[1] ??
            '',
        ),
      );
      const cols = Number(sheet?.[1]) / cell;
      const rows = Number(sheet?.[2]) / cell;
      expect(cols * rows).toBeGreaterThanOrEqual(80);
      const loops = Math.round(
        Number(play()?.timing.duration) / 1000 / (loopOf(state, figureOf(icon)) ?? 0),
      );
      expect(loops).toBeGreaterThan(0);
      const placeAt = placesOf(play()?.frames ?? []);
      const wrong: string[] = [];
      for (let row = 0; row < rows * loops; row++) {
        const start = row / (rows * loops);
        // The end of the round is as near to the start of the next as any other two rows are.
        const end = (row + 1) / (rows * loops);
        const nearEnd = Array.from({ length: 60 }, (_, i) => end - (i + 1) * 5e-8);
        const middles = Array.from(
          { length: cols },
          (_, i) => start + ((i + 0.5) * (end - start)) / cols,
        );
        for (const share of [...middles, ...nearEnd]) {
          const { x, y } = placeAt(share);
          const picture = Math.floor(share * rows * loops * cols);
          const due = [picture, picture + 1].map((n) => n % (rows * cols));
          const shown = (-y / cell) * cols + -x / cell;
          if (-x >= cols * cell || !due.some((n) => Math.abs(n - shown) < 1e-6))
            wrong.push(`${share}: ${x}px ${y}px`);
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it('reads each colour of the page once for a whole reel', () => {
    const read = vi.spyOn(CSSStyleDeclaration.prototype, 'getPropertyValue');
    // A size of its own: the reels made before are kept.
    render(<LiveMark icon={CLAUDE} state="working" size={31} />);
    pass(100);
    const names = read.mock.calls
      .map(([name]) => name)
      .filter((name) => name.startsWith('--mark-'));
    read.mockRestore();
    expect(names.sort()).toEqual(['--mark-claude', '--mark-panel']);
  });

  it('is drawn anew for another size', () => {
    render(<LiveMark icon={CLAUDE} state="working" size={18} />);
    pass(100);
    const small = play()?.frames;
    render(<LiveMark icon={CLAUDE} state="working" size={24} />);
    pass(100);
    expect(play()?.frames).toBeDefined();
    expect(play()?.frames).not.toEqual(small);
    expect(plays.size).toBe(1);
    expect(mark().querySelectorAll('.live-mark__film')).toHaveLength(1);
  });

  it('is taken away when motion is turned off', async () => {
    render(<LiveMark icon={CODEX} state="working" />);
    pass(100);
    await act(async () => {
      setMotionSettings({ animationsEnabled: true, reduceMotion: true });
    });
    expect(film()).toBeNull();
    expect(plays.size).toBe(0);
  });

  // Moving one row up, React takes every row that it passes out of the page and puts it back, which
  // starts a CSS animation over.
  it('goes on where it was when its row, or another, moves in the list', () => {
    const icons = [CLAUDE, CODEX, OTHER];
    const list = (ids: readonly number[]) => (
      <div>
        {ids.map((id) => (
          <div key={id} data-row={id}>
            <LiveMark icon={icons[id % 3]} state={id % 2 ? 'working' : 'needs_you'} size={18} />
          </div>
        ))}
      </div>
    );
    const ids = Array.from({ length: 14 }, (_, id) => id);
    const rows = () => [...host.querySelectorAll<HTMLElement>('[data-row]')];
    const running = () =>
      new Map(
        rows().map((row) => [row.dataset.row, { play: playOf(row), at: playOf(row)?.startTime }]),
      );
    render(list(ids));
    pass(1500);
    const before = running();
    const putBack = vi.spyOn(Node.prototype, 'appendChild');
    render(list([13, ...ids.slice(0, 13)]));
    // Were they left in place, this would show nothing.
    expect(putBack).toHaveBeenCalledTimes(13);
    putBack.mockRestore();
    expect(rows()[0].dataset.row).toBe('13');
    expect(plays.size).toBe(14);
    const after = running();
    for (const [id, was] of before) {
      expect(was.at).toEqual(expect.any(Number));
      expect(after.get(id)?.play).toBe(was.play);
      expect(after.get(id)?.at).toBe(was.at);
    }
    expect(rows().filter((row) => filmOf(row)?.style.animation)).toEqual([]);
  });

  it.each([CLAUDE, CODEX, OTHER])(
    'keeps to the clock from working to waiting and back (%o)',
    (icon) => {
      const loop = loopOf('working', figureOf(icon)) ?? 0;
      render(<LiveMark icon={icon} state="working" />);
      pass(100);
      const first = play();
      const began = momentOf(first, loop);
      const from = performance.now();
      render(<LiveMark icon={icon} state="needs_you" />);
      pass(3000);
      expect(play()?.frames).not.toEqual(first?.frames);
      render(<LiveMark icon={icon} state="working" />);
      pass(3000);
      expect(plays.size).toBe(1);
      expect(play()).not.toBe(first);
      const due = (began + performance.now() - from) % (loop * 1000);
      expect(apart(momentOf(play(), loop), due, loop)).toBeLessThan(1);
    },
  );

  it('is there again when animations are turned back on', async () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    pass(100);
    await act(async () => {
      setMotionSettings({ animationsEnabled: false, reduceMotion: false });
    });
    expect(film()).toBeNull();
    expect(plays.size).toBe(0);
    await act(async () => {
      setMotionSettings({ animationsEnabled: true, reduceMotion: false });
    });
    pass(1000);
    expect(plays.size).toBe(1);
    expect(play()).toBeDefined();
  });

  it('is not made where the system wants reduced motion', () => {
    reducedQuery.matches = true;
    render(<LiveMark icon={CLAUDE} state="working" />);
    pass(1000);
    expect(film()).toBeNull();
    expect(plays.size).toBe(0);
  });

  it('is left alone while the window is hidden, and made once it is back', () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    pass(100);
    const first = play();
    const at = first?.startTime;
    hide(true);
    pass(60_000);
    hide(false);
    pass(1000);
    expect(play()).toBe(first);
    expect(play()?.startTime).toBe(at);
    hide(true);
    render(<LiveMark icon={CLAUDE} state="needs_you" />);
    pass(60_000);
    hide(false);
    pass(3000);
    expect(plays.size).toBe(1);
    expect(play()?.frames).not.toEqual(first?.frames);
  });

  it.each([CLAUDE, CODEX, OTHER])(
    'rests while it is not rendered, and keeps to the clock (%o)',
    (icon) => {
      render(<LiveMark icon={icon} state="working" />);
      pass(100);
      const first = play();
      const at = first?.startTime;
      expect(at).toEqual(expect.any(Number));
      act(() => seen([{ target: mark(), isIntersecting: false }]));
      expect(first?.startTime).toBeNull();
      pass(5000);
      expect(timers()).toBe(0);
      act(() => seen([{ target: mark(), isIntersecting: true }]));
      expect(play()).toBe(first);
      expect(first?.startTime).toBe(at);
    },
  );

  it('ends with its mark', () => {
    render(<LiveMark icon={CLAUDE} state="working" />);
    pass(100);
    expect(plays.size).toBe(1);
    render(null);
    expect(plays.size).toBe(0);
  });

  // What the other figure's parts do is not seen.
  it.each<[MarkFigure, Partial<Pose>]>([
    ['claude', { cx: 0, ln: 0 }],
    ['codex', { legs: [], armL: 0, armR: 0, eye: 0, open: 0 }],
    ['plain', {}],
  ])('ends where it began: %s', (figure, unseen) => {
    const at = (state: MarkState, t: number) => ({ ...pose(figure, state, t), ...unseen });
    for (const state of ['working', 'needs_you'] as const) {
      const loop = loopOf(state, figure) ?? 0;
      expect(loop).toBeGreaterThan(0);
      for (const t of [0.01, 0.3, 1.9])
        expect(samePose(at(state, t), at(state, t + loop))).toBe(true);
    }
  });
});

describe('a program that is only named', () => {
  it('stands still, unnamed, and asks for no frame', () => {
    render(<ProgramMark icon={CLAUDE} size={22} />);
    expect(mark().getAttribute('aria-hidden')).toBe('true');
    expect(mark().dataset.state).toBeUndefined();
    expect(timers()).toBe(0);
  });
});

describe('what a mark says', () => {
  it.each<MarkFigure>(['claude', 'codex', 'plain'])('holds a different pose per state: %s', (f) => {
    const poses = STATES.map((state) => JSON.stringify(stillPose(f, state)));
    expect(new Set(poses).size).toBe(STATES.length);
  });

  it.each([CLAUDE, CODEX, OTHER])('draws a different still picture per state (%o)', (icon) => {
    reducedQuery.matches = true;
    const pictures = STATES.map((state) => {
      render(<LiveMark key={state} icon={icon} state={state} label="" />);
      return mark().innerHTML;
    });
    expect(new Set(pictures).size).toBe(STATES.length);
  });

  it('names its state, or is hidden where the row already does', () => {
    render(<LiveMark icon={CLAUDE} state="needs_you" />);
    expect(mark().getAttribute('role')).toBe('img');
    expect(mark().getAttribute('aria-label')).toBe('Needs you');
    render(<LiveMark icon={CLAUDE} state="needs_you" label="" />);
    expect(mark().getAttribute('aria-hidden')).toBe('true');
    expect(mark().getAttribute('role')).toBeNull();
  });
});
