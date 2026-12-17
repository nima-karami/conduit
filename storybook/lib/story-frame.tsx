import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';
import { SettingsProvider, useSettings } from '../../webview/settings';
import { loadBootFonts } from '../../webview/terminal-fonts';
import { emitStoryMessages, hostFaults, onHostFault } from '../host/story-host';
import { displayPatch, type StoryGlobals, settingsFor } from './globals';

function ApplyDisplay({ globals }: { globals: StoryGlobals }) {
  const { update } = useSettings();
  const { theme, density, fontSize, background, reduceMotion } = globals;
  useLayoutEffect(() => {
    update(displayPatch({ theme, density, fontSize, background, reduceMotion }));
  }, [theme, density, fontSize, background, reduceMotion, update]);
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

export async function markStoryReady(signal: AbortSignal, globals: StoryGlobals) {
  await loadBootFonts(settingsFor(globals));
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  if (!signal.aborted && !document.documentElement.dataset.storyError) {
    document.documentElement.dataset.storyReady = 'true';
  }
}

export function markStoryError(error: unknown) {
  delete document.documentElement.dataset.storyReady;
  document.documentElement.dataset.storyError =
    error instanceof Error ? error.message : String(error);
}
