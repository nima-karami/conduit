import { type RefObject, useEffect, useState } from 'react';
import type { SearchFocus } from './search-index';

const CONTROL = 'button, input, textarea, select';

function find(page: HTMLElement, focus: SearchFocus): HTMLElement | null {
  if (focus === 'heading') return page.querySelector('.settings__head h1');
  if (focus === 'tab') return page.querySelector('[role="tab"][aria-selected="true"]');
  const at = [...page.querySelectorAll<HTMLElement>('[data-setting]')].find(
    (element) => element.dataset.setting === focus.setting,
  );
  if (!at) return null;
  return (
    [...at.querySelectorAll<HTMLElement>(CONTROL)].find(
      (control) => !control.matches(':disabled'),
    ) ?? at
  );
}

/**
 * Hands the focus to something on the page once it is there: a page or its values may still be on
 * their way. Whoever presses anything first keeps the focus they have.
 */
export function useSettingFocus(page: RefObject<HTMLElement | null>) {
  const [wanted, want] = useState<{ focus: SearchFocus } | null>(null);
  useEffect(() => {
    const root = page.current;
    if (!wanted || !root) return;
    const give = () => {
      const target = find(root, wanted.focus);
      target?.focus();
      return target !== null;
    };
    if (give()) {
      want(null);
      return;
    }
    const stop = () => want(null);
    const arrived = new MutationObserver(() => {
      if (give()) stop();
    });
    arrived.observe(root, { childList: true, subtree: true });
    root.addEventListener('pointerdown', stop);
    root.addEventListener('keydown', stop);
    return () => {
      arrived.disconnect();
      root.removeEventListener('pointerdown', stop);
      root.removeEventListener('keydown', stop);
    };
  }, [wanted, page]);
  return (focus: SearchFocus) => want({ focus });
}
