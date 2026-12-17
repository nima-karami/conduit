// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SizeHint } from '../../webview/components/size-hint';

it('explains another owner and lets the user claim via the button', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const claim = vi.fn();
  try {
    await act(async () =>
      root.render(<SizeHint owner={{ owner: 'other', name: 'Mac' }} onClaim={claim} />),
    );
    expect(host.querySelector('[role=status]')?.textContent).toBe('Sized for Mac');
    const button = host.querySelector('button');
    expect(button?.textContent).toBe('Use this size');
    button?.focus();
    expect(document.activeElement).toBe(button);
    // jsdom does not dispatch the activation click for a native button's Enter key.
    await act(async () => button?.click());
    expect(claim).toHaveBeenCalledOnce();

    await act(async () =>
      root.render(<SizeHint owner={{ owner: 'other', name: null }} onClaim={claim} />),
    );
    expect(host.querySelector('[role=status]')?.textContent).toBe('Sized for another window');
    await act(async () =>
      root.render(<SizeHint owner={{ owner: 'you', name: null }} onClaim={claim} />),
    );
    expect(host.childElementCount).toBe(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
