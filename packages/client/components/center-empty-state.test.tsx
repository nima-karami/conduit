// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CenterEmptyState } from './empty-state';

vi.mock('../settings/settings', () => ({
  useSettings: () => ({ settings: { shortcuts: {}, defaultAgentId: 'shell:bash' } }),
}));

it('holds one primary button whose shortcut is in the tooltip, and no explaining', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const start = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  act(() => root.render(<CenterEmptyState repos={[]} agents={[]} onNewSession={start} />));
  const button = host.querySelector<HTMLButtonElement>('.btn--primary');
  expect(host.textContent).toBe('Start an agent');
  expect(host.querySelectorAll('button')).toHaveLength(1);
  expect(button?.title).toMatch(/^Start an agent \(.+N\)$/);
  act(() => button?.click());
  expect(start).toHaveBeenCalledOnce();
  act(() => root.unmount());
  host.remove();
});
