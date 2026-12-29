/// <reference path="../types/monaco-basic-languages.d.ts" />
/// <reference path="../types/monaco-internal.d.ts" />
import '../appearance/fonts';
import '../styles.css';
import { initialSettings } from '../bridge';
import { installUnclaimedDropGuard } from '../drag-drop/unclaimed-drop-guard';
import { drawWith } from '../on-demand-view';
import { loadBootFonts } from '../terminal/terminal-fonts';

export { App } from '../app';
export {
  initialSettings,
  installBrowserShell,
  installTransport,
  networkEvents,
  openAgent,
  openBell,
} from '../bridge';
export { SettingsProvider } from '../settings/settings';
export { TooManyTabs, tooManyTabs } from './too-many-tabs';

/** The page holds their place before Conduit's own styles, which override some of them. */
let styles: Promise<void> | null = null;
function libraryStyles(): Promise<void> {
  styles ??= loadLibraryStyles().catch((error) => {
    styles = null;
    throw error;
  });
  return styles;
}
function loadLibraryStyles(): Promise<void> {
  const link = document.querySelector<HTMLLinkElement>('#library-styles');
  if (!link?.disabled) return Promise.resolve();
  return new Promise((loaded, failed) => {
    link.onload = () => loaded();
    link.onerror = () => {
      link.disabled = true;
      failed(new Error('styles failed to load'));
    };
    link.disabled = false;
  });
}
export function prepareBrowser() {
  installUnclaimedDropGuard(window);
  drawWith(libraryStyles);
  return loadBootFonts(initialSettings);
}

// A run on GitHub shows which checks this change selects.
