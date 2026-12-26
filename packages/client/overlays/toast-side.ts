import { type RefObject, useLayoutEffect } from 'react';

// The stack sits beside open drawers so every control in their scrollable bodies remains reachable.
const drawerClearances = new Map<symbol, number>();
const footClearances = new Map<symbol, number>();

function apply(property: string, clearances: Map<symbol, number>) {
  const { style } = document.documentElement;
  const clearance = Math.max(0, ...clearances.values());
  if (clearance > 0) style.setProperty(property, `${Math.ceil(clearance)}px`);
  else style.removeProperty(property);
}

export function useToastSide(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const drawer = ref.current;
    if (!drawer) return;
    const key = Symbol();
    const measure = () => {
      drawerClearances.set(key, window.innerWidth - drawer.getBoundingClientRect().left);
      apply('--toast-side', drawerClearances);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(drawer);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      drawerClearances.delete(key);
      apply('--toast-side', drawerClearances);
    };
  }, [ref]);
}

/** A ref for what stands at the window's foot with controls of its own: the stack sits above it. */
export function keepToastsAbove(foot: HTMLElement | null) {
  if (!foot) return;
  const key = Symbol();
  const measure = () => {
    const { top, height } = foot.getBoundingClientRect();
    // Not laid out, on another tab of the phone: it covers nothing.
    footClearances.set(key, height ? window.innerHeight - top : 0);
    apply('--toast-foot', footClearances);
  };
  measure();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
  observer?.observe(foot);
  // The keyboard shrinks the shell, which moves the foot without changing its size.
  const shell = foot.closest('.shell');
  if (shell) observer?.observe(shell);
  window.addEventListener('resize', measure);
  return () => {
    observer?.disconnect();
    window.removeEventListener('resize', measure);
    footClearances.delete(key);
    apply('--toast-foot', footClearances);
  };
}
