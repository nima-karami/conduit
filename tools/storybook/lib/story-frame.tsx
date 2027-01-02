import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';
import { SettingsProvider, useSettings } from '../../../packages/client/settings/settings';
import { emitStoryMessages, hostFaults, onHostFault } from '../host/story-host';
import { displayPatch, type StoryGlobals } from './globals';

function ApplyDisplay({ globals }: { globals: StoryGlobals }) {
  const { update } = useSettings();
  const { theme, density, fontSize, animations } = globals;
  useLayoutEffect(() => {
    update(displayPatch({ theme, density, fontSize, animations }));
  }, [theme, density, fontSize, animations, update]);
  return null;
}

export function StoryFrame(p: { globals: StoryGlobals; children: ReactNode }): ReactElement {
  const faults = useSyncExternalStore(onHostFault, hostFaults);
  useEffect(() => {
    emitStoryMessages();
  }, []);
  return (
    <SettingsProvider>
      {faults.length > 0 && (
        <div role="alert">{faults.map(({ kind, name }) => `${kind}: ${name}`).join(', ')}</div>
      )}
      <ApplyDisplay globals={p.globals} />
      {p.children}
    </SettingsProvider>
  );
}

async function waitForAnimationFrame() {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

async function waitForFiniteAnimations(signal: AbortSignal) {
  while (!signal.aborted) {
    const animations = document
      .getAnimations()
      .filter(
        (animation) =>
          animation.playState === 'running' &&
          animation.playbackRate !== 0 &&
          Number.isFinite(animation.effect?.getComputedTiming().endTime),
      );
    if (!animations.length) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        signal.removeEventListener('abort', finish);
        resolve();
      };
      signal.addEventListener('abort', finish, { once: true });
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(finish);
    });
  }
}

export async function markStoryReady(signal: AbortSignal) {
  await waitForAnimationFrame();
  await waitForFiniteAnimations(signal);
  await waitForAnimationFrame();
  if (!signal.aborted && !document.documentElement.dataset.storyError) {
    document.documentElement.dataset.storyReady = 'true';
  }
}

export function markStoryError(error: unknown) {
  delete document.documentElement.dataset.storyReady;
  document.documentElement.dataset.storyError =
    error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message
      : String(error);
}
