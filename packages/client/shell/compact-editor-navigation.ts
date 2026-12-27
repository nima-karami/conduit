import { useEffect, useLayoutEffect, useRef } from 'react';
import { onDemand, useOnDemand } from '../on-demand';
import { useStableCallback } from '../use-stable-callback';
import type { connectCompactBrowserHistory } from './compact-browser-history';
import type { NavStop } from './navigation';

const browserHistory = onDemand(() => import('./compact-browser-history'));
type BrowserHistory = ReturnType<typeof connectCompactBrowserHistory>;

/** A list is drawn anew when the window changes shape, and the agent's row in it is another element. */
function standIn(target: HTMLElement | undefined): HTMLElement | undefined {
  const agent = target?.dataset.agent;
  if (!agent || target.isConnected) return target;
  const rows = document.querySelectorAll<HTMLElement>(`[data-agent="${CSS.escape(agent)}"]`);
  return [...rows].find((row) => row.checkVisibility());
}

export function useCompactEditorNavigation({
  compact,
  browser,
  editor,
  ready,
  goBack,
  goForward,
  onPop,
  account,
}: {
  compact: boolean;
  browser: boolean;
  editor: boolean;
  ready: boolean;
  goBack(): void;
  goForward(): void;
  onPop(stop?: NavStop): void;
  account(): string | null;
}) {
  const trail = useRef<BrowserHistory | null>(null);
  const mounted = useRef(true);
  const opener = useRef<HTMLElement | null>(null);
  const focusAt = useRef(new Map<string, HTMLElement>());
  const restoreTo = useRef<string | undefined>(undefined);
  const loaded = useOnDemand(
    browserHistory,
    browser && compact && (editor || !!history.state?.conduitEditor),
  );

  const connect = useStableCallback(
    (module: Awaited<ReturnType<typeof browserHistory.load>>) =>
      (trail.current ??= module.connectCompactBrowserHistory(account, onPop, goBack, goForward)),
  );
  const beforeEditor = useStableCallback((open: () => void) => {
    if (!compact || !browser || trail.current) return open();
    if (loaded) {
      connect(loaded);
      open();
    } else {
      void browserHistory.load().then(
        (module) => {
          if (!mounted.current) return;
          connect(module);
          open();
        },
        () => {
          if (mounted.current) open();
        },
      );
    }
  });

  useEffect(() => {
    if (browser && compact && ready && loaded) connect(loaded).resume();
  }, [browser, compact, connect, loaded, ready]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      trail.current?.dispose();
      trail.current = null;
    };
  }, []);

  useEffect(() => {
    if (!compact) return;
    const pointer = (event: PointerEvent) => {
      opener.current =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('button, a, [role="treeitem"], [tabindex]')
          : null;
    };
    const keyboard = () => {
      opener.current = null;
    };
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', keyboard, true);
    return () => {
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('keydown', keyboard, true);
    };
  }, [compact]);

  useLayoutEffect(() => {
    if (!restoreTo.current) return;
    const target = standIn(focusAt.current.get(restoreTo.current));
    restoreTo.current = undefined;
    if (target?.isConnected) target.focus({ preventScroll: true });
  });

  return {
    beforeEditor,
    record: useStableCallback((from: NavStop, key: string | undefined, to: NavStop) => {
      const target = opener.current ?? document.activeElement;
      if (key && target instanceof HTMLElement && target !== document.body)
        focusAt.current.set(key, target);
      opener.current = null;
      trail.current?.record(from, to);
    }),
    replace: useStableCallback((stop: NavStop) => trail.current?.replace(stop)),
    step: useStableCallback((direction: -1 | 1) => {
      if (!trail.current?.move(direction)) (direction < 0 ? goBack : goForward)();
    }),
    restoreTo,
    hasBack: !!trail.current?.canBack(),
  };
}
