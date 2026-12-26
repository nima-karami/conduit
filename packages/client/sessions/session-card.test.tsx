// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentRow } from './session-card';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const noop = () => {};

it('a click in the row’s gaps or on its marks selects the agent; its own buttons do not', () => {
  const onSelect = vi.fn();
  const onPin = vi.fn();
  act(() =>
    root.render(
      <AgentRow
        session={{ id: 'a', name: 'near', status: 'running' }}
        row={{
          depth: 0,
          state: 'idle',
          effectiveState: 'idle',
          stateSince: 0,
          childIds: [],
          descendantCount: 0,
          childState: null,
          folded: false,
        }}
        icon={{ type: 'kind', kind: 'terminal' }}
        label="near"
        tooltip=""
        now={0}
        selected={false}
        tabbable
        onSelect={onSelect}
        onPin={onPin}
        onFold={noop}
      />,
    ),
  );
  const click = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)?.click());

  click('.session');
  click('.session__machine');
  click('.session__age');
  expect(onSelect).toHaveBeenCalledTimes(3);

  click('.session__pin');
  expect(onPin).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledTimes(3);
});
