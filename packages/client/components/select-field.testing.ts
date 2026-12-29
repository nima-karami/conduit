import { act } from 'react';
import { vi } from 'vitest';

// The menu measures itself, which jsdom cannot.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

/** The app's dropdown by its accessible name. */
export function selectField(root: ParentNode, name: string): HTMLButtonElement {
  const field = root.querySelector<HTMLButtonElement>(`button.selectfield[aria-label="${name}"]`);
  if (!field) throw new Error(`No "${name}" field`);
  return field;
}

/** Opens the field and picks the entry that reads `label`. */
export async function pickOption(field: HTMLButtonElement, label: string): Promise<void> {
  await act(async () => field.click());
  const item = [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')].find(
    (entry) => entry.textContent === label,
  );
  if (!item) throw new Error(`No "${label}" in the menu`);
  await act(async () => item.click());
}
