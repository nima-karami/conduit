import { afterEach, describe, expect, it, vi } from 'vitest';
import { Body, EDGES } from '../motion/body';
import { joinedTo } from '../motion/piece';
import { Entrance, type Place } from './entrance';

afterEach(() => vi.restoreAllMocks());

const at = (id: string, box: Place['box'], on?: string): Place => ({
  id,
  box,
  radius: 14,
  ...(on && { on }),
});
const BAR = at('app', [12, 12, 1428, 69]);
const LEFT = at('left', [12, 80, 276, 888]);
const MAIN = at('main', [287, 117, 1032, 845]);
const TAB = at('main-tab', [287, 80, 462, 117], 'main');
const RIGHT = at('right', [1043, 80, 1428, 888]);
const BOTTOM = at('bottom', [287, 856, 1032, 888]);
const EDITOR = [BAR, LEFT, MAIN, TAB, RIGHT, BOTTOM];
const DASHBOARD = [BAR, LEFT, at('main', [287, 80, 1428, 888])];
const SPLIT = [
  BAR,
  LEFT,
  at('main', [287, 117, 655, 845]),
  at('main-tab', [287, 80, 420, 117], 'main'),
  at('split', [665, 117, 1032, 845]),
  at('split-tab', [665, 80, 800, 117], 'split'),
  RIGHT,
  BOTTOM,
];
const NO_RIGHT = [
  BAR,
  LEFT,
  at('main', [287, 117, 1428, 845]),
  TAB,
  at('bottom', [287, 856, 1428, 888]),
];

const FROM = { x: 720, y: 426, size: 132 };
const HOME = { x: 35, y: 41, size: 20 };
const FRAME = 1 / 60;
const byId = (places: readonly Place[]) => new Map(places.map((place) => [place.id, place]));

/** Where a place's shape comes to rest. */
const rest = (places: readonly Place[], place: Place) => {
  const mother = places.find(({ id }) => id === place.on);
  return mother ? joinedTo(mother.box, place.box) : place.box;
};

/** Plays it at 60 Hz and tells when each began, when all was still and how far any point went past. */
function play(places: readonly Place[]) {
  const entrance = new Entrance(places, FROM, HOME, 1440);
  const began = new Map<string, number>();
  /** Which side of its place each point came from, once it was clearly off it. */
  const came = new Map<string, number>();
  const past = new Map<string, number>();
  let seconds = 0;
  while (!entrance.over && seconds < 5) {
    seconds += FRAME;
    entrance.step(FRAME, byId(places));
    for (const { id, strings } of entrance.shapes()) {
      const goal = rest(places, byId(places).get(id) as Place);
      if (!began.has(id)) began.set(id, seconds);
      for (const edge of EDGES)
        for (const [i, point] of Array.from(strings?.[edge] ?? []).entries()) {
          const off = point - goal[edge];
          const key = `${id} ${edge} ${i}`;
          if (!came.has(key) && Math.abs(off) > 2) came.set(key, Math.sign(off));
          const beyond = -(came.get(key) ?? 0) * off;
          past.set(id, Math.max(past.get(id) ?? 0, beyond));
        }
    }
  }
  return { entrance, began, seconds, past };
}

/** The drawing's times, a clock 1.45 times faster than the real one, to the frame it falls in. */
const expectBegan = (began: Map<string, number>, drawn: Record<string, number>) => {
  expect([...began.keys()].sort((a, b) => (began.get(a) ?? 0) - (began.get(b) ?? 0))).toEqual(
    Object.keys(drawn),
  );
  for (const [id, time] of Object.entries(drawn)) {
    expect(began.get(id), id).toBeGreaterThan(time / 1.45 - 0.001);
    expect(began.get(id), id).toBeLessThan(time / 1.45 + FRAME + 0.001);
  }
};

describe('the order and times of the entrance', () => {
  it('for the Editor: bar, left, middle with its tab, right, bottom bar, still after 1.7 s', () => {
    const { began, seconds } = play(EDITOR);
    expectBegan(began, {
      app: 0.73,
      left: 0.93,
      main: 1.23,
      'main-tab': 1.4,
      right: 1.58,
      bottom: 1.76,
    });
    expect(seconds).toBeCloseTo(1.74, 1);
  });

  it('for the Dashboard: what is not there is left out, and it is over sooner', () => {
    const { began, seconds } = play(DASHBOARD);
    expectBegan(began, { app: 0.73, left: 0.93, main: 1.23 });
    expect(seconds).toBeLessThan(1.6);
  });

  it('for a split editor: the second group is a middle panel, and it takes no longer', () => {
    const { began, seconds } = play(SPLIT);
    const order = [...began.keys()].filter((id) => !id.endsWith('-tab'));
    expect(order).toEqual(['app', 'left', 'main', 'split', 'right', 'bottom']);
    expect(seconds).toBeLessThan(1.78);
  });

  it('without a right panel the bottom bar moves up', () => {
    const { began } = play(NO_RIGHT);
    expectBegan(began, { app: 0.73, left: 0.93, main: 1.23, 'main-tab': 1.4, bottom: 1.41 });
  });
});

describe('the bodies', () => {
  it.each([
    ['Editor', EDITOR],
    ['Dashboard', DASHBOARD],
    ['split editor', SPLIT],
    ['no right panel', NO_RIGHT],
  ])('pass their places by at most 1 px (%s)', (_, places) => {
    const { past, entrance } = play(places);
    expect(entrance.over).toBe(true);
    for (const [id, beyond] of past) expect(beyond, id).toBeLessThanOrEqual(1);
  });

  it('are stepped at most 1/240 s at a time, however long a frame took', () => {
    const step = vi.spyOn(Body.prototype, 'step');
    const entrance = new Entrance(EDITOR, FROM, HOME, 1440);
    while (!entrance.over) entrance.step(0.1, byId(EDITOR));
    expect(step).toHaveBeenCalled();
    expect(Math.max(...step.mock.calls.map(([seconds]) => seconds))).toBeLessThanOrEqual(1 / 240);
  });

  it('have no wet fill left and are in their places at the end', () => {
    const { entrance } = play(EDITOR);
    for (const shape of entrance.shapes()) {
      expect(shape.wet ?? 0, shape.id).toBeLessThan(0.02);
      const goal = rest(EDITOR, byId(EDITOR).get(shape.id) as Place);
      for (const edge of EDGES)
        expect(Math.abs(shape.box[edge] - goal[edge]), shape.id).toBeLessThan(1);
    }
  });

  it('give a panel that comes late the turn it would have had', () => {
    const entrance = new Entrance([BAR, LEFT, MAIN], FROM, HOME, 1440);
    entrance.step(FRAME, byId([BAR, LEFT, MAIN]));
    const began = new Map<string, number>();
    for (let t = FRAME; t < 1.6; t += FRAME) {
      entrance.step(FRAME, byId(EDITOR));
      for (const { id } of entrance.shapes()) if (!began.has(id)) began.set(id, t + FRAME);
    }
    expect(began.get('right')).toBeCloseTo(1.58 / 1.45, 1);
    expect(began.get('bottom')).toBeCloseTo(1.76 / 1.45, 1);
  });

  it('give birth to the first column under the place of the app bar, which is still coming', () => {
    const places = [BAR, LEFT, MAIN];
    const entrance = new Entrance(places, FROM, HOME, 1440);
    for (let t = 0; t < 1.6; t += FRAME) {
      entrance.step(FRAME, byId(places));
      const born = entrance.shapes().find(({ id }) => id === 'left');
      if (!born) continue;
      expect(born.box[1]).toBeCloseTo(BAR.box[3] - 43, 0);
      return;
    }
    expect.fail('the first column never came');
  });

  it('drop what leaves the page and take up what comes into it', () => {
    const entrance = new Entrance([BAR, LEFT], FROM, HOME, 1440);
    for (let i = 0; i < 60; i++) entrance.step(FRAME, byId([BAR, LEFT]));
    for (let i = 0; i < 90; i++) entrance.step(FRAME, byId([BAR, MAIN, TAB]));
    expect(entrance.shapes().map(({ id }) => id)).toEqual(['app', 'main', 'main-tab']);
  });
});

describe('what stands on a panel', () => {
  it('is covered before its panel is there and all there at the end', () => {
    const entrance = new Entrance(EDITOR, FROM, HOME, 1440);
    entrance.step(FRAME, byId(EDITOR));
    expect(entrance.surfacing('main', 700)).toMatchObject({ full: 0, edge: 0, complete: false });
    while (!entrance.over) entrance.step(FRAME, byId(EDITOR));
    for (const id of ['app', 'left', 'main', 'main-tab', 'right', 'bottom'])
      expect(entrance.surfacing(id, 800).complete, id).toBe(true);
  });

  it('surfaces row after row from the top, and along the bar from the left', () => {
    const entrance = new Entrance(EDITOR, FROM, HOME, 1440);
    for (let t = 0; t < 1.3; t += FRAME) entrance.step(FRAME, byId(EDITOR));
    const main = entrance.surfacing('main', 700);
    expect(main.across).toBe(false);
    expect(main.edge).toBeGreaterThan(main.full);
    expect(main.edge).toBeLessThan(700);
    expect(entrance.surfacing('app', 1400).across).toBe(true);
  });
});

describe('the logo', () => {
  it('ends its swing, glides to the app bar and leaves it to the bar', () => {
    const entrance = new Entrance(EDITOR, FROM, HOME, 1440);
    expect(entrance.logo()).toMatchObject({ x: 720, y: 426, size: 132, amp: 1, opacity: 1 });
    for (let t = 0; t < 0.7; t += FRAME) entrance.step(FRAME, byId(EDITOR));
    const landed = entrance.logo();
    expect(landed.amp).toBe(0);
    expect(landed.x).toBeCloseTo(35, 0);
    expect(landed.y).toBeCloseTo(41, 0);
    expect(landed.size).toBeCloseTo(20, 0);
    for (let t = 0; t < 0.4; t += FRAME) entrance.step(FRAME, byId(EDITOR));
    expect(entrance.logo().opacity).toBe(0);
  });
});
