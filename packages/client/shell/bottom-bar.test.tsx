// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { BottomBar } from './bottom-bar';

it('shows the selected agent location without presenting actions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<BottomBar machine={null} branch={null} worktree={null} />));
    expect(host.querySelector('footer')).toBeNull();
    await act(async () =>
      root.render(
        <BottomBar machine="Studio" branch="release" worktree="review" connection="Offline" />,
      ),
    );
    for (const text of ['Studio', 'release', 'review', 'Offline']) {
      expect(host.textContent).toContain(text);
    }
    expect(host.querySelector('button, a, [tabindex]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('takes the branch button where one is given, in place of the name', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <BottomBar
          machine={null}
          branch="release"
          worktree={null}
          branchMenu={<button type="button">release</button>}
        />,
      ),
    );
    expect(host.querySelectorAll('[data-status-item="branch"]')).toHaveLength(1);
    expect(host.querySelector('[data-status-item="branch"] button')?.textContent).toBe('release');
    expect(host.textContent).toBe('release');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
