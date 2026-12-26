import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, vi } from 'vitest';
import { createFakeNetwork } from '../dashboard/network.fake';
import { createPeopleCloud, peopleDirectory } from '../dashboard/people/people.fake';
import { type Navigation, NavigationContext, NetworkStoreContext } from '../shell/seams';

const CONTROLS =
  'button, a, input, [role=radio], [role=switch], [role=option], [role=menuitem], [role=menuitemcheckbox]';
/** As a screen reader has it: a mark's letter isn't part of the name. */
function spoken(el: Element) {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden=true]')) hidden.remove();
  return copy.textContent;
}
const nameOf = (el: Element) =>
  (
    el.getAttribute('aria-label') ??
    document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ??
    el.closest('label')?.textContent ??
    spoken(el) ??
    ''
  ).trim();

/** One page or dialog in jsdom over the fake people network, driven by the names of its controls. */
export function peopleHarness() {
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Element.prototype.scrollIntoView ??= () => {};
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    root = createRoot(document.body.appendChild(document.createElement('div')));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  const text = () => document.body.textContent ?? '';
  const all = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(CONTROLS)].filter((el) => nameOf(el) === name);
  const get = (name: string) => all(name).at(-1);
  const need = (name: string) => {
    const found = get(name);
    if (!found) throw new Error(`No ${name} in: ${text()}`);
    return found;
  };
  return {
    text,
    get,
    need,
    alert: () =>
      [...document.querySelectorAll('[role=alert]')].map((el) => el.textContent).join(''),
    press: (name: string) => act(async () => need(name).click()),
    async type(name: string, value: string) {
      const input = need(name) as unknown as HTMLInputElement;
      await act(async () => {
        const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') ?? {};
        set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    async pick(field: string, option: string) {
      await act(async () => need(field).click());
      await act(async () => need(option).click());
    },
    async show(
      children: ReactNode,
      {
        cloud = createPeopleCloud(),
        ...options
      }: Omit<NonNullable<Parameters<typeof createFakeNetwork>[0]>, 'cloud'> & {
        cloud?: ReturnType<typeof createPeopleCloud>;
      } = {},
      navigation: Partial<Navigation> = {},
    ) {
      const network = createFakeNetwork({
        directory: peopleDirectory,
        ...options,
        cloud: cloud.cloud,
      });
      const nav: Navigation = {
        place: { view: 'dashboard', section: 'people' },
        go() {},
        back() {},
        forward() {},
        ...navigation,
      };
      await act(async () =>
        root.render(
          <NetworkStoreContext value={network.store}>
            <NavigationContext value={nav}>{children}</NavigationContext>
          </NetworkStoreContext>,
        ),
      );
      return { ...cloud, network };
    },
  };
}
