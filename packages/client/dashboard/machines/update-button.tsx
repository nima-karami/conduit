import { type RefObject, useLayoutEffect, useRef } from 'react';
import { IconWorking } from '../../loading/loading';
import { MACHINES_STR } from './machines-strings';

/** Keeps the keyboard while the update runs, which `disabled` would drop, and hands it to `next` when it goes. */
export function UpdateButton({
  state,
  onUpdate,
  next,
}: {
  state: 'offered' | 'running';
  onUpdate(): void;
  next: RefObject<HTMLElement | null>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own && document.activeElement === own) next.current?.focus();
    };
  }, [next]);
  const running = state === 'running';
  return (
    <button
      ref={button}
      type="button"
      className="btn btn--sm"
      aria-disabled={running || undefined}
      aria-busy={running || undefined}
      onClick={() => !running && onUpdate()}
    >
      {running && <IconWorking size={12} />}
      {MACHINES_STR.update}
    </button>
  );
}
