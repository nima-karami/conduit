import {
  type JSX,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { log } from '../log';
import { motionAllowed, onMotionAllowedChange } from '../motion/allowed';
import { onDemand, useOnDemand } from '../on-demand';
import { whenIdle } from '../when-idle';
import type { Place } from './arrival';
import type { Kind } from './skeleton';
import './loading.css';

// The first load has a size limit: all the drawing comes later.
export const drawing = onDemand(async () => {
  const { createPlace, createLogo, createLevel, animateDrop } = await import('./arrival');
  return { createPlace, createLogo, createLevel, animateDrop };
});
whenIdle(() => {
  drawing.load().catch((error) =>
    log.error('renderer', 'loading: the drawing code failed to load', {
      name: error instanceof Error ? error.name : typeof error,
    }),
  );
});

/** When the waiting began: the pause before any look counts from here, not from the code. */
export const useSince = () => useState(() => performance.now())[0];

interface Look {
  kind: Kind;
  /** The height in px held while it waits, for a box that is as high as its content. */
  room?: number;
}

function Under({
  kind,
  room,
  place,
  box: Box = 'div',
}: Look & { place?: RefObject<Place | null>; box?: 'div' | 'span' }) {
  const host = useRef<HTMLDivElement & HTMLSpanElement>(null);
  const code = useOnDemand(drawing, true);
  const since = useSince();
  useLayoutEffect(() => {
    if (!code || !host.current) return;
    const made = code.createPlace(host.current, kind, since);
    if (place) place.current = made;
    return () => {
      made.remove();
      if (place) place.current = null;
    };
  }, [code, kind, since, place]);
  return (
    <Box ref={host} className="still-water__under" style={{ minHeight: room }} aria-hidden="true" />
  );
}

/** see docs/specs/2026-12-26-ui-polish-and-search.md §9: a quick load says nothing. */
const SAID_AFTER_MS = 1000;

/** Beside the busy box and there before its words: a reader may keep back what is said inside a busy
    one, and what comes with its text. */
function Said({ label }: { label: string }) {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), SAID_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <span className="sr-only" role="status">
      {due && label}
    </span>
  );
}

/** `ready` content is drawn over what waited for it. `label` is said to screen readers while it waits. */
export function Loading({
  ready,
  kind,
  label,
  room,
  framed = false,
  children,
}: Look & {
  ready: boolean;
  label: string;
  /** The content holds a frame or a web view, now or soon, and those can't be bent. */
  framed?: boolean;
  children: ReactNode;
}): JSX.Element {
  /** At rest: no look is left. */
  const [settled, setSettled] = useState(ready);
  if (!ready && settled) setSettled(false);
  const place = useRef<Place>(null);
  const content = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another kind is another place, which the content has to arrive at anew
  useLayoutEffect(() => {
    if (!ready || settled) return;
    const waited: Place | null = place.current;
    if (!waited || !content.current) {
      setSettled(true);
      return;
    }
    return waited.arrive(content.current, () => setSettled(true), framed);
  }, [ready, settled, kind]);
  return (
    <>
      <div className="still-water" aria-busy={ready ? undefined : true}>
        {!settled && <Under kind={kind} room={room} place={place} />}
        {ready && (
          <div className="still-water__content" ref={content}>
            {children}
          </div>
        )}
      </div>
      {!ready && <Said label={label} />}
    </>
  );
}

/** For a place whose wait is drawn elsewhere: nothing until it is `ready`, and only said meanwhile. */
export function Awaited({
  ready,
  label,
  children,
}: {
  ready: boolean;
  label: string;
  children: ReactNode;
}): JSX.Element {
  if (ready) return <>{children}</>;
  return (
    <>
      <div className="still-water" aria-busy="true" />
      <Said label={label} />
    </>
  );
}

/** Only the waiting half, where the content comes in another element. */
export function Waiting({
  kind,
  label,
  room,
  inline,
}: Look & {
  label?: string;
  /** Spans, for a place in the middle of a text: a `div` can't stand in a paragraph. */
  inline?: boolean;
}): JSX.Element {
  const Box = inline ? 'span' : 'div';
  return (
    <>
      <Box className="still-water" aria-busy="true">
        <Under kind={kind} room={room} box={Box} />
      </Box>
      {label && <Said label={label} />}
    </>
  );
}

/** The logo, for a page, a dialog or a terminal. */
export function LogoWaiting({
  label,
  size = 72,
}: {
  /** Left out in a dialog that has the name already and takes the focus. */
  label?: string;
  size?: number;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const code = useOnDemand(drawing, true);
  const since = useSince();
  useEffect(() => {
    if (!code || !host.current) return;
    return code.createLogo(host.current, size, since);
  }, [code, size, since]);
  return (
    <>
      <div className="still-water still-water--logo" aria-busy="true">
        {/* The room the logo will take, so that nothing moves when it comes. */}
        <div
          ref={host}
          className="still-water__logo"
          style={{ minHeight: size * 1.64 }}
          aria-hidden="true"
        />
      </div>
      {label && <Said label={label} />}
    </>
  );
}

/** In the place of a control's icon while it works. Decorative: the control says so itself. */
export function IconWorking({ size = 16 }: { size?: number }): JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null);
  const code = useOnDemand(drawing, true);
  const moving = useSyncExternalStore(onMotionAllowedChange, motionAllowed);
  useEffect(() => {
    if (!code || !canvas.current) return;
    return code.animateDrop(canvas.current, size, moving);
  }, [code, size, moving]);
  return (
    <canvas
      ref={canvas}
      className="drop-mark"
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}
