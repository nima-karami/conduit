// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Surface, watchSurfaces } from '../motion/surfaces';
import { ModalLayer } from './modal-layer';
import { openedFrom } from './surface-origin';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) => act(async () => root.render(node));
const fire = (target: EventTarget, event: Event) =>
  act(async () => {
    target.dispatchEvent(event);
  });
const key = (name: string) => new KeyboardEvent('keydown', { key: name, bubbles: true });

describe('openedFrom', () => {
  it('is the control just pressed, until something else is done', async () => {
    await render(<button type="button">Open</button>);
    const button = host.querySelector('button') as HTMLButtonElement;
    const press = () => act(async () => button.click());

    await press();
    expect(openedFrom()).not.toBeNull();

    await fire(window, key('Shift'));
    expect(openedFrom()).not.toBeNull();

    await fire(window, key('k'));
    expect(openedFrom()).toBeNull();

    await press();
    await fire(window, new MouseEvent('contextmenu', { bubbles: true }));
    expect(openedFrom()).toBeNull();
  });
});

describe('ModalLayer in the motion', () => {
  it('takes part as its dialog, and not at all where told so', async () => {
    const seen: Surface[] = [];
    const stop = watchSurfaces({
      added: (surface) => seen.push(surface),
      removed: () => {},
      changed: () => {},
    });
    await render(
      <>
        <ModalLayer>
          <div role="dialog">one</div>
        </ModalLayer>
        <ModalLayer surface={null}>
          <div>two</div>
        </ModalLayer>
      </>,
    );
    stop();

    expect(seen.map((s) => [s.element.textContent, s.spec.layer])).toEqual([['one', 'dialog']]);
  });

  it('gives up the old content whole when the dialog shows something else', async () => {
    const left: (string | null)[] = [];
    const stop = watchSurfaces({
      added: () => {},
      removed: ({ element }) => left.push(element.textContent),
      changed: () => {},
    });
    const dialog = (shows: string) => (
      <ModalLayer surface={{ id: 'new-agent', shows }}>
        <div role="dialog">{shows}</div>
      </ModalLayer>
    );
    await render(dialog('agent'));
    await render(dialog('folders'));
    stop();

    expect(left).toEqual(['agent']);
  });
});
