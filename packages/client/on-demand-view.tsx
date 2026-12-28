import {
  type ComponentType,
  Component as ReactComponent,
  type ReactNode,
  Suspense,
  use,
  useEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { isDesktop } from './bridge';
import { EmptyState } from './components/empty-state';
import { type FocusHolder, LOAD_STR, LoadingDialog } from './components/loading-dialog';
import { startOver } from './host/start-over';
import { log } from './log';
import { type OnDemand, onDemand } from './on-demand';
import { registeredInPlaceOf, whenOnTop } from './overlays/overlay-store';

let look: () => Promise<void> = async () => {};
/** What has to be here before anything on demand is drawn. */
export function drawWith(load: () => Promise<void>): void {
  look = load;
}

/** Desktop has its code on disk; only its own next attempt can help there. */
function freshPage(): void {
  if (!isDesktop) void startOver();
}

class LoadBoundary extends ReactComponent<
  { retry(): void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof LoadFailed)) throw error;
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <EmptyState
        variant="pane"
        role="alert"
        title={LOAD_STR.failed}
        action={
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => {
              freshPage();
              this.props.retry();
              this.setState({ failed: false });
            }}
          >
            {LOAD_STR.retry}
          </button>
        }
      />
    );
  }
}
class LoadFailed extends Error {}

const drawable = <T,>(fetch: () => Promise<T>) =>
  onDemand(async () => (await Promise.all([fetch(), look()]))[0]);

/** A component that is downloaded when it is first drawn, and drawn at once when it is here. */
export function onDemandView<P extends object>(
  fetch: () => Promise<ComponentType<P>>,
  meanwhile?: (props: P) => ReactNode,
) {
  return onDemandViews(fetch)((view) => view, meanwhile);
}

/**
 * Components that share one download, for those that lie next to or inside each other: once one is
 * drawn the others are too, so none of them moves when a later one comes. `meanwhile` holds the
 * place of one that is a panel of the page, or its neighbours would close up and open again.
 */
export function onDemandViews<T>(fetch: () => Promise<T>) {
  const part = drawable(fetch);
  return <P extends object>(
    pick: (loaded: T) => ComponentType<P>,
    meanwhile: (props: P) => ReactNode = () => null,
  ) => viewOf(part, pick, meanwhile);
}

function viewOf<T, P extends object>(
  part: OnDemand<T>,
  pick: (loaded: T) => ComponentType<P>,
  meanwhile: (props: P) => ReactNode,
) {
  let asked: Promise<T> | null = null;
  function View(props: P) {
    asked ??= part.load().catch((cause) => {
      throw new LoadFailed('code failed to load', { cause });
    });
    const Loaded = pick(part.now() ?? use(asked));
    return <Loaded {...props} />;
  }
  function OnDemandView(props: P) {
    const [, again] = useReducer((n: number) => n + 1, 0);
    return (
      <LoadBoundary
        retry={() => {
          asked = null;
          again();
        }}
      >
        <Suspense fallback={meanwhile(props)}>
          <View {...props} />
        </Suspense>
      </LoadBoundary>
    );
  }
  return Object.assign(OnDemandView, { preload: () => part.load() });
}

/** A dialog that is downloaded when it is first opened, and holds the keyboard from that moment. */
export function onDemandDialog<P extends { onClose(): void }>(
  fetch: () => Promise<ComponentType<P>>,
): ComponentType<P>;
export function onDemandDialog<P extends object>(
  fetch: () => Promise<ComponentType<P>>,
  close: (props: P) => void,
): ComponentType<P>;
export function onDemandDialog<P extends { onClose?(): void }>(
  fetch: () => Promise<ComponentType<P>>,
  close: (props: P) => void = (props) => props.onClose?.(),
): ComponentType<P> {
  const part = drawable(fetch);
  return function OnDemandDialog(props: P) {
    const [Loaded, setLoaded] = useState<ComponentType<P> | null>(() => part.now());
    const [failed, setFailed] = useState(false);
    const [attempt, again] = useReducer((n: number) => n + 1, 0);
    const holder = useRef<FocusHolder>(null);
    // biome-ignore lint/correctness/useExhaustiveDependencies: each attempt asks once more
    useEffect(() => {
      if (Loaded) return;
      part.load().then(
        (loaded) => {
          // In one go: a dialog remembers what had the focus, and no key may come in between.
          const held = holder.current;
          const above = held?.release();
          const draw = () => flushSync(() => setLoaded(() => loaded));
          const id = held ? registeredInPlaceOf(held.overlay, draw) : draw();
          if (!above) return;
          const own = document.activeElement;
          above.focus();
          if (id && own instanceof HTMLElement) whenOnTop(id, () => own.focus());
        },
        (error) => {
          log.error('renderer', 'code failed to load', { error });
          setFailed(true);
        },
      );
    }, [Loaded, attempt]);
    if (Loaded) return <Loaded {...props} />;
    return (
      <LoadingDialog
        ref={holder}
        failed={failed}
        onRetry={() => {
          freshPage();
          setFailed(false);
          again();
        }}
        onClose={() => close(props)}
      />
    );
  };
}
