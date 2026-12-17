import type { Terminal } from '@xterm/xterm';
import { globalsFromUrl, settingsFor } from '../lib/globals';
import { installStoryHost } from './story-host';

installStoryHost(settingsFor(globalsFromUrl(location.search)));

declare global {
  interface Window {
    __terms?: Record<string, Terminal>;
  }
}

// TerminalPane exposes its rendered buffer to the harness when this registry is present.
window.__terms = {};
