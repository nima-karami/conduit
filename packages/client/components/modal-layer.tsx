import {
  Fragment,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useSurface } from '../motion/surfaces';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { useReturnedFocus } from '../overlays/use-returned-focus';
import { inPaint, openedFrom, poppedFrom, toastSince } from './surface-origin';

export interface ModalLayerProps
  extends Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children'> {
  /** A click that also began on the scrim. */
  onDismiss?: () => void;
  /** Escape from the overlay stack, in place of `onDismiss` — for a modal whose Escape steps back
   *  rather than closes. The stack binds keydown in the capture phase, so no inner handler can. */
  onEscape?: () => void;
  /** Shortcuts work over it, as over Settings. */
  opensMore?: boolean;
  backdropClass?: string;
  /** The dialog is the child. `id` is for two that are one dialog changing its size, and `shows`
   *  tells them apart. Null where the child paints no panel, or takes part by itself. */
  surface?: { id: string; shows?: string } | null | undefined;
  /** It leaves what was pressed as a drop and goes back into it, in the colours of that. */
  pops?: boolean;
  /** True once what the dialog started is to have the focus, not what opened the dialog. */
  handedOn?: RefObject<boolean>;
  children: ReactNode;
}

/** A portaled backdrop, stacked by mount order among the app's open modals. */
export function ModalLayer({
  onDismiss,
  onEscape,
  opensMore,
  backdropClass = 'modal__backdrop',
  surface,
  pops = false,
  handedOn,
  children,
  onClick,
  onMouseDown,
  style,
  ...rest
}: ModalLayerProps) {
  const pressed = useRef(false);
  const { depth } = useOverlayEntry('modal', onEscape ?? onDismiss, opensMore);

  const id = useId();
  const [opener] = useState(openedFrom);
  const [popping] = useState(() => (pops ? poppedFrom() : undefined));
  const backdrop = useRef<HTMLDivElement>(null);
  useReturnedFocus(backdrop, handedOn);
  const dialog = useRef<HTMLElement | null>(null);
  const left = useRef<number | null>(null);
  useLayoutEffect(() => {
    // The motion puts its canvas in here too.
    dialog.current = backdrop.current?.querySelector<HTMLElement>(':scope > :not(canvas)') ?? null;
  });
  useLayoutEffect(() => {
    left.current = null;
    return () => {
      left.current = performance.now();
    };
  }, []);
  useSurface(
    dialog,
    surface === null
      ? null
      : {
          id: `dialog:${id}`,
          ...surface,
          layer: 'dialog',
          pops: popping,
          from: () =>
            (left.current === null ? null : toastSince(left.current)) ?? opener?.() ?? null,
        },
  );

  return createPortal(
    <div
      ref={backdrop}
      className={backdropClass}
      style={{
        zIndex: `calc(var(--layer-modal) + ${Math.max(depth, 0)})`,
        ...(popping?.paint && inPaint(popping.paint)),
        ...style,
      }}
      onMouseDown={(e) => {
        onMouseDown?.(e);
        pressed.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        onClick?.(e);
        // Text selected in a field and let go out here clicks the scrim too.
        if (pressed.current && e.target === e.currentTarget) onDismiss?.();
      }}
      {...rest}
    >
      {/* Another element for other content, so the motion can let the old one fade. */}
      <Fragment key={surface?.shows}>{children}</Fragment>
    </div>,
    document.body,
  );
}
