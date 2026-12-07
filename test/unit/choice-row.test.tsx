// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ChoiceRow } from '../../webview/components/choice-row';

it('renders a rich label as one choice without using the theme’s label button', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const choose = vi.fn();
  try {
    await act(async () =>
      root.render(
        <ChoiceRow
          title="Invite someone"
          description="You decide what they can reach."
          onClick={choose}
        />,
      ),
    );
    const button = host.querySelector('button');
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect(button?.type).toBe('button');
    expect(button?.classList.contains('btn')).toBe(false);
    expect(button?.querySelector('strong')?.textContent).toBe('Invite someone');
    expect(button?.querySelector('span')?.textContent).toBe('You decide what they can reach.');
    await act(async () => button?.click());
    expect(choose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
