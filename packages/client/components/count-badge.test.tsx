// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Counted } from './count-badge';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const badge = async (count: number, urgent?: boolean) => {
  await act(async () =>
    root.render(
      <Counted count={count} urgent={urgent}>
        <svg data-icon />
      </Counted>,
    ),
  );
  return host.querySelector('.topbar__badge');
};

describe('a count on an icon', () => {
  it('keeps the icon and draws nothing at zero', async () => {
    expect(await badge(0)).toBeNull();
    expect(host.querySelector('.counted > [data-icon]')).not.toBeNull();
  });

  it('shows the number up to 99, then 99+', async () => {
    expect((await badge(99))?.textContent).toBe('99');
    expect((await badge(100))?.textContent).toBe('99+');
  });

  it('is left out of the accessible tree, for the control to say', async () => {
    expect((await badge(2))?.getAttribute('aria-hidden')).toBe('true');
  });

  it('marks an urgent count', async () => {
    expect((await badge(2, true))?.classList.contains('topbar__badge--urgent')).toBe(true);
    expect((await badge(2))?.classList.contains('topbar__badge--urgent')).toBe(false);
  });
});
