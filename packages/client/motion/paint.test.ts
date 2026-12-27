// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { dimmed, hostPaint, originPaint } from './paint';

afterEach(() => document.body.replaceChildren());

function control(fill: string, border = '') {
  const page = document.createElement('div');
  page.style.cssText = 'background-color: rgb(10, 10, 14); --bg: #000';
  const button = document.createElement('button');
  button.style.cssText = `background-color: ${fill}; ${border}`;
  page.append(button);
  document.body.append(page);
  return button;
}
const EDGE = 'border: 1px solid rgb(60, 60, 64)';

it('what opens out of a surface has its colours', () => {
  expect(originPaint(control('rgb(16, 16, 20)', EDGE))).toEqual({
    paint: { fill: 'rgb(16, 16, 20)', edge: 'rgb(60, 60, 64)' },
    joined: true,
  });
});

it('a button in a signal colour is no surface: what it stands on is', () => {
  const { paint, joined } = originPaint(control('rgb(255, 80, 140)', EDGE));
  expect(paint.fill).toBe('rgb(10, 10, 14)');
  expect(joined).toBe(false);
});

it('a row takes the tint of what it stands on, a control does not', () => {
  const row = control('rgba(0, 0, 0, 0)');
  const tinted = document.createElement('div');
  tinted.style.backgroundColor = 'rgba(255, 255, 255, 0.1)';
  row.replaceWith(tinted);
  tinted.append(row);
  expect(hostPaint(row).fill).toBe('rgb(10, 10, 14)');
  expect(hostPaint(row, true).fill).toBe('rgb(35, 35, 38)');
});

it('is seen through the scrim as far as that is there', () => {
  const paint = { fill: 'rgb(100, 100, 100)', edge: 'rgb(200, 200, 200)' };
  expect(dimmed(paint, 'rgba(0, 0, 0, 0.5)', 0)).toEqual(paint);
  expect(dimmed(paint, 'rgba(0, 0, 0, 0.5)', 1)).toEqual({
    fill: 'rgb(50, 50, 50)',
    edge: 'rgb(100, 100, 100)',
  });
});
