// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type Surface, watchSurfaces } from '../motion/surfaces';
import { DashPanel, PanelPage } from './dashboard-panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let stop: () => void;
const panels = new Set<Surface>();

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  stop = watchSurfaces({
    added: (surface) => panels.add(surface),
    removed: (surface) => panels.delete(surface),
    changed: () => {},
  });
});
afterEach(() => {
  act(() => root.unmount());
  stop();
  host.remove();
});

const render = (page: string | null, children: ReactNode) =>
  act(() => root.render(<PanelPage.Provider value={page}>{children}</PanelPage.Provider>));
const specs = () => [...panels].map(({ spec }) => spec);

const twoPanels = (
  <>
    <DashPanel surface="main" />
    <DashPanel surface="col-0" />
  </>
);

it('gives the columns the main panel as their home', () => {
  render('agents', twoPanels);
  expect(specs()).toMatchObject([
    { id: 'main', home: undefined, shows: 'agents' },
    { id: 'col-0', home: 'main' },
  ]);
});

it('takes no part while its page is off screen', () => {
  render('agents', twoPanels);
  render(null, twoPanels);
  expect(specs()).toEqual([]);
});

it('is a plain element without an id', () => {
  render('agents', <DashPanel surface={null} className="lib" />);
  expect(specs()).toEqual([]);
  expect(host.firstElementChild?.className).toBe('lib');
});
