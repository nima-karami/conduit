// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerFocusTarget, requestDocFocus } from '../editor/focus-targets';
import { ModalLayer, type ModalLayerProps } from './modal-layer';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let host: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
});

function mount() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  return root;
}

/** Typed `createElement(ModalLayer, props)` wrapper — `ModalLayerProps.children` is required. */
function layer(props: ModalLayerProps & { key?: string }) {
  return createElement(ModalLayer, props);
}

describe('ModalLayer', () => {
  it('backdrop is a child of document.body with the default class', async () => {
    const r = mount();
    await act(async () => {
      r.render(layer({ children: createElement('div', null, 'box') }));
    });
    const backdrop = document.body.querySelector(':scope > .modal__backdrop');
    expect(backdrop).not.toBeNull();
  });

  it('backdropClass replaces the default', async () => {
    const r = mount();
    await act(async () => {
      r.render(
        layer({
          backdropClass: 'mermaid-zoom__backdrop',
          children: createElement('div', null, 'box'),
        }),
      );
    });
    expect(document.body.querySelector(':scope > .mermaid-zoom__backdrop')).not.toBeNull();
    expect(document.body.querySelector(':scope > .modal__backdrop')).toBeNull();
  });

  it('two layers get z-index strings calc(var(--layer-modal) + 0) and + 1, in mount order regardless of tree order', async () => {
    const r = mount();

    function Harness() {
      const [showA, setShowA] = useState(false);
      // B is first in the tree but A mounts first via the state flip below.
      return createElement(
        'div',
        null,
        showA && layer({ key: 'a', children: createElement('span', null, 'a') }),
        layer({ key: 'b', children: createElement('span', null, 'b') }),
        createElement('button', { onClick: () => setShowA(true) }),
      );
    }

    await act(async () => {
      r.render(createElement(Harness));
    });
    // Only B mounted so far.
    await act(async () => {});
    let backdrops = document.body.querySelectorAll<HTMLElement>(':scope > .modal__backdrop');
    expect(backdrops.length).toBe(1);

    host.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await act(async () => {});

    backdrops = document.body.querySelectorAll<HTMLElement>(':scope > .modal__backdrop');
    expect(backdrops.length).toBe(2);
    // B mounted first (depth 0), A mounted second (depth 1) — mount order, not tree order.
    const zB = backdrops[0].style.zIndex;
    const zA = backdrops[1].style.zIndex;
    expect(zB).toBe('calc(var(--layer-modal) + 0)');
    expect(zA).toBe('calc(var(--layer-modal) + 1)');
  });

  it('the later-mounted layer is later in document.body', async () => {
    const r = mount();
    await act(async () => {
      r.render(
        createElement('div', null, layer({ key: 'x', children: createElement('span', null, 'x') })),
      );
    });
    await act(async () => {
      r.render(
        createElement(
          'div',
          null,
          layer({ key: 'x', children: createElement('span', null, 'x') }),
          layer({ key: 'y', children: createElement('span', null, 'y') }),
        ),
      );
    });
    const backdrops = [...document.body.querySelectorAll<HTMLElement>(':scope > .modal__backdrop')];
    expect(backdrops.length).toBe(2);
    expect(backdrops[0].querySelector('span')?.textContent).toBe('x');
    expect(backdrops[1].querySelector('span')?.textContent).toBe('y');
  });

  it('closing the first re-derives the second to + 0', async () => {
    const r = mount();

    function Harness() {
      const [showA, setShowA] = useState(true);
      return createElement(
        'div',
        null,
        showA && layer({ key: 'a', children: createElement('span', null, 'a') }),
        layer({ key: 'b', children: createElement('span', null, 'b') }),
        createElement('button', { onClick: () => setShowA(false) }),
      );
    }

    await act(async () => {
      r.render(createElement(Harness));
    });
    await act(async () => {});

    host.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await act(async () => {});

    const backdrops = document.body.querySelectorAll<HTMLElement>(':scope > .modal__backdrop');
    expect(backdrops.length).toBe(1);
    expect(backdrops[0].style.zIndex).toBe('calc(var(--layer-modal) + 0)');
  });

  it('click on the backdrop calls onDismiss; click on a child does not', async () => {
    const onDismiss = vi.fn();
    const r = mount();
    await act(async () => {
      r.render(layer({ onDismiss, children: createElement('button', null, 'child') }));
    });
    const backdrop = document.body.querySelector('.modal__backdrop') as HTMLElement;
    const child = backdrop.querySelector('button') as HTMLElement;
    /** A browser sends the click to what holds both ends, which here is the backdrop. */
    const drag = (from: HTMLElement, clicked: HTMLElement) =>
      act(async () => {
        from.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        clicked.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

    await drag(child, child);
    expect(onDismiss).not.toHaveBeenCalled();
    // Selecting text and letting go outside the dialog.
    await drag(child, backdrop);
    expect(onDismiss).not.toHaveBeenCalled();

    await drag(backdrop, backdrop);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('the focus when a dialog goes', () => {
  const button = (name: string, props = {}) =>
    createElement('button', { 'aria-label': name, ...props });
  const named = (name: string) =>
    document.querySelector<HTMLElement>(`[aria-label="${name}"]`) as HTMLElement;
  const page = (...dialogs: ReturnType<typeof layer>[]) =>
    createElement('div', null, button('opener'), button('other'), ...dialogs);
  const dialog = (name: string) =>
    layer({ key: name, children: button(name, { autoFocus: true }) });
  const show = async (r: Root, node: ReturnType<typeof page>) => act(async () => r.render(node));

  it('returns to what opened it', async () => {
    const r = mount();
    await show(r, page());
    named('opener').focus();
    await show(r, page(dialog('first')));
    expect(document.activeElement).toBe(named('first'));
    await show(r, page());
    expect(document.activeElement).toBe(named('opener'));
  });

  it('draws the ring there after a key and none after a click', async () => {
    const r = mount();
    await show(r, page());
    for (const [way, quiet] of [
      [new MouseEvent('click', { detail: 1 }), true],
      [new KeyboardEvent('keydown', { key: 'Escape' }), false],
    ] as const) {
      named('opener').removeAttribute('data-pointer-focus');
      named('opener').focus();
      await show(r, page(dialog('first')));
      window.dispatchEvent(way);
      await show(r, page());
      expect(document.activeElement).toBe(named('opener'));
      expect(named('opener').hasAttribute('data-pointer-focus')).toBe(quiet);
    }
  });

  it('stays where whoever closed it has put it', async () => {
    const r = mount();
    await show(r, page());
    named('opener').focus();
    await show(r, page(dialog('first')));
    named('other').focus();
    await show(r, page());
    expect(document.activeElement).toBe(named('other'));
  });

  it('comes back only when the Enter that closed the dialog is up', async () => {
    const r = mount();
    const key = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { key: 'Enter' }));
    await show(r, page());
    named('opener').focus();
    await show(r, page(dialog('first')));
    key('keydown');
    await show(r, page());
    expect(document.activeElement).toBe(document.body);
    key('keyup');
    expect(document.activeElement).toBe(named('opener'));
  });

  it('is left free once what the dialog started is to have it', async () => {
    const r = mount();
    const handedOn = { current: false };
    await show(r, page());
    named('opener').focus();
    await show(
      r,
      page(layer({ key: 'first', handedOn, children: button('first', { autoFocus: true }) })),
    );
    handedOn.current = true;
    await show(r, page());
    expect(document.activeElement).toBe(document.body);
  });

  it('finds the way back past a dialog that opened another and has gone', async () => {
    const r = mount();
    await show(r, page());
    named('opener').focus();
    await show(r, page(dialog('first')));
    await show(r, page(dialog('second')));
    expect(document.activeElement).toBe(named('second'));
    await show(r, page());
    expect(document.activeElement).toBe(named('opener'));
  });

  it('leaves it free for a document that is still coming', async () => {
    const r = mount();
    await show(r, page());
    named('opener').focus();
    await show(r, page(dialog('first')));
    requestDocFocus('doc:late');
    await show(r, page());
    expect(document.activeElement).toBe(document.body);
    const focus = vi.fn();
    registerFocusTarget('doc:late', { focus })();
    expect(focus).toHaveBeenCalled();
  });
});
