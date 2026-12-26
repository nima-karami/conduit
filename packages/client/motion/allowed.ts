import type { AppSettings } from '@conduit/workspace/settings';

/**
 * The one place that decides how much moves. The answer is on <html> as `data-motion` for the
 * styles and here as functions for the scripts; nothing else asks the settings or the system.
 */
export type MotionLevel = 'full' | 'reduced' | 'off';

type Asked = Pick<AppSettings, 'animationsEnabled' | 'reduceMotion'>;

const REDUCED = '(prefers-reduced-motion: reduce)';
/** The phone's pages are one surface, edge to edge: there are no panels to move. */
const PHONE = '(max-width: 599px)';

let asked: Asked = { animationsEnabled: true, reduceMotion: false };
const listeners = new Set<() => void>();

const query = (media: string) => (typeof matchMedia === 'function' ? matchMedia(media) : null);

export function motionLevel(): MotionLevel {
  if (!asked.animationsEnabled) return 'off';
  return asked.reduceMotion || query(REDUCED)?.matches ? 'reduced' : 'full';
}

/** A still picture: what would end is at its end, and what would not end is gone. */
function end(animations: Animation[]): void {
  for (const animation of animations) {
    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
    else animation.cancel();
  }
}

function write(): void {
  const level = motionLevel();
  const root = document.documentElement;
  if (root.dataset.motion === level) return;
  root.dataset.motion = level;
  // Asked after the attribute, so that ours already last no time and only the others are left.
  if (level === 'off') end(document.getAnimations?.() ?? []);
}

export function setMotionSettings({ animationsEnabled, reduceMotion }: Asked): void {
  if (animationsEnabled === asked.animationsEnabled && reduceMotion === asked.reduceMotion) return;
  asked = { animationsEnabled, reduceMotion };
  write();
  for (const listener of listeners) listener();
}

export function onMotionLevelChange(listener: () => void): () => void {
  const system = query(REDUCED);
  system?.addEventListener('change', listener);
  listeners.add(listener);
  return () => {
    system?.removeEventListener('change', listener);
    listeners.delete(listener);
  };
}

/** For `scrollIntoView` and its like. */
export function scrollBehavior(): ScrollBehavior {
  return motionLevel() === 'full' ? 'smooth' : 'auto';
}

/** Full motion, a GPU to draw with (rendering-mode.ts), and room for panels to move. */
export function motionAllowed(): boolean {
  return (
    // A page that cannot be asked gets none.
    typeof matchMedia === 'function' &&
    motionLevel() === 'full' &&
    document.documentElement.dataset.softwareRendering === undefined &&
    !matchMedia(PHONE).matches
  );
}

export function onMotionAllowedChange(listener: () => void): () => void {
  const unsubscribe = onMotionLevelChange(listener);
  const phone = matchMedia(PHONE);
  phone.addEventListener('change', listener);
  const flags = new MutationObserver(listener);
  flags.observe(document.documentElement, { attributeFilter: ['data-software-rendering'] });
  return () => {
    unsubscribe();
    phone.removeEventListener('change', listener);
    flags.disconnect();
  };
}

if (typeof document !== 'undefined') {
  write();
  query(REDUCED)?.addEventListener('change', write);
  // Third-party styles (Monaco, xterm, React Flow, Mermaid) do not read `--motion`.
  for (const type of ['transitionrun', 'animationstart']) {
    document.addEventListener(
      type,
      ({ target }) => {
        if (motionLevel() === 'off' && target instanceof Element)
          end(target.getAnimations?.({ subtree: true }) ?? []);
      },
      true,
    );
  }
}
