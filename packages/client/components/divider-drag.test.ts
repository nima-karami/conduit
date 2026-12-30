import { describe, expect, it } from 'vitest';
import { draggedTo, type Grows, keyedTo, leanOf, spoken } from './divider-drag';

const panel = { least: 180, most: 640, unit: 1 };
const halves = { least: 0.2, most: 0.8, unit: 1000 };
const drag = (over: Partial<Parameters<typeof draggedTo>[0]>) =>
  draggedTo({
    from: 300,
    moved: 0,
    grows: 'right',
    bounds: panel,
    alt: false,
    closes: false,
    ...over,
  });

describe('the size a drag gives', () => {
  it.each<[Grows, number]>([
    ['right', 340],
    ['down', 340],
    ['left', 260],
    ['up', 260],
  ])('grows %s from where it was pressed', (grows, expected) => {
    expect(drag({ grows, moved: 40 }).value).toBe(expected);
  });

  it('stops at a limit and says by how many pixels the pointer is past it', () => {
    expect(drag({ moved: 400 })).toEqual({ value: 640, over: 60, closing: false });
    expect(drag({ moved: -150 })).toEqual({ value: 180, over: -30, closing: false });
  });

  it('closes only past 80 px under the smallest, and only where closing exists', () => {
    expect(drag({ moved: -200, closes: true }).closing).toBe(false);
    expect(drag({ moved: -201, closes: true }).closing).toBe(true);
    expect(drag({ moved: -500 }).closing).toBe(false);
  });

  it('counts pixels in the units of the value', () => {
    expect(drag({ from: 0.4, moved: 50, bounds: halves }).value).toBeCloseTo(0.45);
    expect(drag({ from: 0.4, moved: 900, bounds: halves })).toMatchObject({ value: 0.8 });
    expect(drag({ from: 0.4, moved: 900, bounds: halves }).over).toBeCloseTo(500);
  });

  it('holds on within 10 px of the held size, unless Alt is down', () => {
    const near = { from: 0.4, moved: 91, bounds: halves, holdAt: 0.5 };
    expect(drag(near).value).toBe(0.5);
    expect(drag({ ...near, alt: true }).value).toBeCloseTo(0.491);
    expect(drag({ ...near, moved: 89 }).value).toBeCloseTo(0.489);
  });
});

describe('the size a key gives', () => {
  const at = { value: 300, standard: 264, bounds: panel };
  const key = (name: string, grows: Grows = 'right', shift = false) =>
    keyedTo(name, shift, { ...at, grows });

  it('steps 16 px, or 64 with Shift, along the way it grows', () => {
    expect(key('ArrowRight')).toEqual({ value: 316, past: 0 });
    expect(key('ArrowLeft', 'right', true)).toEqual({ value: 236, past: 0 });
    expect(key('ArrowLeft', 'left')).toEqual({ value: 316, past: 0 });
    expect(key('ArrowUp', 'up')).toEqual({ value: 316, past: 0 });
    expect(key('ArrowDown', 'up')).toEqual({ value: 284, past: 0 });
  });

  it('goes to the limits with Home and End, and to the standard size with Enter', () => {
    expect(key('Home')?.value).toBe(180);
    expect(key('End')?.value).toBe(640);
    expect(key('Enter')?.value).toBe(264);
  });

  it('says which way it was stopped at a limit', () => {
    expect(keyedTo('ArrowRight', false, { ...at, value: 640, grows: 'right' })).toEqual({
      value: 640,
      past: 1,
    });
    expect(keyedTo('ArrowLeft', false, { ...at, value: 180, grows: 'right' })?.past).toBe(-1);
  });

  it('leaves alone the arrows of the other direction and every other key', () => {
    expect(key('ArrowUp')).toBeNull();
    expect(key('ArrowLeft', 'up')).toBeNull();
    expect(key('Escape')).toBeNull();
    expect(key('a')).toBeNull();
  });
});

describe('what is said of the size', () => {
  it('gives pixels as they are and a share as percent', () => {
    expect(spoken(300.4, panel, 'pixels')).toEqual({
      now: 300,
      min: 180,
      max: 640,
      text: '300 pixels',
    });
    expect(spoken(0.5, halves, 'percent')).toEqual({
      now: 50,
      min: 20,
      max: 80,
      text: '50 percent',
    });
  });
});

it('leans further the further past the limit, never 4 px', () => {
  expect(leanOf(0)).toBe(0);
  expect(leanOf(20)).toBeGreaterThan(1);
  expect(leanOf(-20)).toBe(-leanOf(20));
  expect(leanOf(10_000)).toBeLessThanOrEqual(4);
});
