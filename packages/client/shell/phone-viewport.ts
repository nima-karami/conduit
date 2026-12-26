import { useLayoutEffect, useSyncExternalStore } from 'react';

/** Below the keyboard's top edge. Pinch zoom also shrinks the visual viewport, and must not count. */
export function visibleHeight(): number {
  const viewport = window.visualViewport;
  return viewport && viewport.scale === 1 && window.innerHeight - viewport.height > 80
    ? Math.round(viewport.height)
    : window.innerHeight;
}

function onViewportResize(listener: () => void) {
  window.visualViewport?.addEventListener('resize', listener);
  return () => window.visualViewport?.removeEventListener('resize', listener);
}

/** For what is placed by script: CSS has --phone-viewport-height. */
export function useVisibleHeight(): number {
  return useSyncExternalStore(onViewportResize, visibleHeight);
}

export function usePhoneViewport(enabled: boolean) {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !viewport) return;
    const shell = document.documentElement;
    const property = '--phone-viewport-height';
    let pending: ReturnType<typeof setTimeout> | undefined;
    function sync() {
      // On touch screens the keyboard can shrink the visual viewport while leaving 100vh alone.
      const height = visibleHeight();
      if (height < window.innerHeight) shell.style.setProperty(property, `${height}px`);
      else shell.style.removeProperty(property);
    }
    // Waits for the keyboard's animation to reach its resting size.
    function resized() {
      clearTimeout(pending);
      pending = setTimeout(sync, 120);
    }
    sync();
    viewport.addEventListener('resize', resized);
    return () => {
      clearTimeout(pending);
      viewport.removeEventListener('resize', resized);
      shell.style.removeProperty(property);
    };
  }, [enabled]);
}
