import { describe, expect, it } from 'vitest';
import type { Box } from './piece';
import { Pop, type Start } from './pop';

const DIALOG: Box = [400, 300, 900, 600];
const BUTTON: Start = { box: [200, 100, 330, 130], radius: 7, joined: true };
const rounded = (box: Box) => box.map(Math.round);

function run(pop: Pop, seconds: number, each: (pop: Pop) => void = () => {}) {
  for (let t = 0; t < seconds; t += 1 / 120) {
    pop.step(1 / 120);
    each(pop);
  }
}
const opened = (start: Start | null) => {
  const pop = new Pop(DIALOG, 12, start);
  pop.open(DIALOG, 12);
  return pop;
};
const standing = () => Pop.standing(DIALOG, 12);

describe('opening', () => {
  it('begins inside the control, which is one surface with it at first', () => {
    const pop = opened(BUTTON);
    const [left, top, right, bottom] = pop.box;
    expect(left).toBeGreaterThan(BUTTON.box[0]);
    expect(top).toBeGreaterThan(BUTTON.box[1]);
    expect(right).toBeLessThan(BUTTON.box[2]);
    expect(bottom).toBeLessThan(BUTTON.box[3]);
    expect(pop.control).toEqual(BUTTON.box);
  });
  it('flies as a drop and is wide only once it opens', () => {
    const pop = opened(BUTTON);
    run(pop, 0.18, () => expect(pop.isWide).toBe(false));
    run(pop, 2);
    expect(pop.isWide).toBe(true);
    expect(rounded(pop.box)).toEqual(DIALOG);
    expect(pop.neck).toBeNull();
    expect(pop.unrest).toBe(0);
  });
  it('comes from its own middle where nothing was pressed', () => {
    const pop = opened(null);
    expect(pop.box).toEqual([630, 430, 670, 470]);
    expect(pop.neck).toBeNull();
    run(pop, 2);
    expect(rounded(pop.box)).toEqual(DIALOG);
  });
  it('leaves a control that is no surface without moving it', () => {
    expect(opened({ ...BUTTON, joined: false }).neck).toBeNull();
  });
  it('ends at a place that changed while it was on its way', () => {
    const pop = opened(BUTTON);
    run(pop, 0.1);
    pop.open([400, 280, 900, 640], 12);
    run(pop, 2);
    expect(rounded(pop.box)).toEqual([400, 280, 900, 640]);
  });
});

describe('closing', () => {
  it('goes back into its control, which takes it with a ripple', () => {
    const pop = standing();
    pop.close(BUTTON);
    let furthest = 0;
    run(pop, 1.5, ({ neck, isIn }) => {
      if (isIn) furthest = Math.max(furthest, ...(neck?.at[3] ?? []));
    });
    expect(pop.isOver).toBe(true);
    expect(furthest).toBeGreaterThan(BUTTON.box[3] + 1);
  });
  it('goes into its own middle where there is nothing to go back into', () => {
    const pop = standing();
    pop.close(null);
    run(pop, 1);
    expect(pop.isOver).toBe(true);
    const [left, top, right, bottom] = pop.box;
    expect(Math.round((left + right) / 2)).toBe(650);
    expect(Math.round((top + bottom) / 2)).toBe(450);
  });
  it('is not over while it is still on its way', () => {
    const pop = standing();
    pop.close(BUTTON);
    run(pop, 0.1);
    expect(pop.isOver).toBe(false);
    expect(pop.unrest).toBeGreaterThan(0);
  });
  it('opens again from where it is', () => {
    const pop = standing();
    pop.close(BUTTON);
    run(pop, 0.1);
    const { box } = pop;
    pop.open(DIALOG, 12);
    expect(pop.box).toEqual(box);
    run(pop, 2);
    expect(rounded(pop.box)).toEqual(DIALOG);
    expect(pop.isOver).toBe(false);
  });
});
