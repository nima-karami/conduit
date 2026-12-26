import type { Terminal } from '@xterm/xterm';
import { chooseShell } from '../fixtures/shells';
import { globalsFromUrl, settingsFor } from '../lib/globals';
import { installStoryHost } from './story-host';

installStoryHost(settingsFor(globalsFromUrl(location.search)));
chooseShell(new URLSearchParams(location.search).get('id') ?? '');

declare global {
  interface Window {
    __terms?: Record<string, Terminal>;
  }
}

// TerminalPane exposes its rendered buffer to the harness when this registry is present.
window.__terms = {};
