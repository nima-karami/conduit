import { useEffect, useRef, useState } from 'react';
import { getOverlays } from '../overlays/overlay-store';
import { isTerminalEntry } from '../typing-guard';
import { useStableCallback } from '../use-stable-callback';

type Drawer = 'sessions' | 'explorer';

export function useEditorDrawer(narrow: boolean, editor: boolean) {
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const close = useStableCallback(() => {
    const focus = opener.current;
    opener.current = null;
    setDrawer(null);
    requestAnimationFrame(() => {
      if (focus?.isConnected) focus.focus({ preventScroll: true });
    });
  });

  const open = useStableCallback((next: Drawer, control?: HTMLElement) => {
    if (drawer === next) return;
    opener.current =
      control ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setDrawer(next);
  });

  useEffect(() => {
    if (!narrow || !editor) {
      setDrawer(null);
      opener.current = null;
    }
  }, [narrow, editor]);

  const shown = narrow && editor ? drawer : null;
  const dismissible = shown !== null;
  useEffect(() => {
    if (!dismissible) return;
    const key = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        getOverlays().length ||
        isTerminalEntry(document.activeElement)
      )
        return;
      event.preventDefault();
      close();
    };
    const outside = (event: PointerEvent) => {
      if (
        getOverlays().length ||
        !(event.target instanceof Element) ||
        event.target.closest(
          '[data-compact-drawer], [data-editor-drawer-toggle], [data-right-view]',
        )
      )
        return;
      close();
    };
    window.addEventListener('keydown', key);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [dismissible, close]);

  return { drawer: shown, open, close };
}
