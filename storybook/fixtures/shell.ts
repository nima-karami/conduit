import { fn } from 'storybook/test';
import type { DirEntryDTO } from '../../src/protocol';
import { sessionSections } from '../../src/session-sections';
import { buildStatusBarModel } from '../../src/status-bar-model';
import { type RemoteSessionRow, remoteKeyId } from '../../webview/remote-sessions';
import type { WorkbenchChromeContextValue } from '../../webview/workbench-chrome-state';
import type { StoryHostSpec } from '../host/story-host';
import { demoSessions } from './base';

export const shellSession = {
  ...demoSessions[0],
  home: '/demo/orchard',
  roots: ['/demo/catalogue-notes'],
  missingRoots: ['/demo/catalogue-notes'],
};
export const shellFolders = sessionSections(shellSession);
export const shellEntries: DirEntryDTO[] = [
  { name: 'src', kind: 'dir' },
  { name: 'catalogue.md', kind: 'file' },
  { name: 'package.json', kind: 'file' },
];

export const releaseBody = `### Added
- Preview the orchard catalogue before publishing.

### Fixed
- Keep archived varieties hidden from search results.
- Preserve the selected growing region when reopening the catalogue.`;
export const shellChangelog = `# Changelog

## [1.4.0] - 2026-01-12

${releaseBody}

## [1.3.0] - 2025-12-10

### Added
- Import a catalogue from a spreadsheet.
`;

export function filesHost(entries = shellEntries): StoryHostSpec {
  return { on: { readDir: ({ path }, emit) => emit({ type: 'dirEntries', path, entries }) } };
}

export const fileActions = {
  onOpenFile: fn(),
  setMenu: fn(),
  revealPath: fn(),
  openExternalApp: fn(),
  openWithChooser: fn(),
  openAsSession: fn(),
  copyToClipboard: fn(),
};

export const chrome: WorkbenchChromeContextValue = {
  rightOpen: true,
  rightTab: 'files',
  togglePanel: fn(),
  openPanel: fn(),
  status: buildStatusBarModel({
    sessions: demoSessions,
    activeId: demoSessions[0].id,
    entries: [],
  }),
  presence: null,
  setAway: fn(),
  commandHint: 'Ctrl + Shift + P',
  focusAttention: fn(),
  update: { status: null, dismissed: false, dismiss: fn(), reveal: fn(), openNotes: fn() },
};

const remoteKey = { machineId: 'orchard-preview', sessionId: 'preview-check' };
export const offlineRemoteSession: RemoteSessionRow = {
  key: remoteKey,
  id: remoteKeyId(remoteKey),
  machineName: 'Orchard preview',
  machineState: 'down',
  parentSessionId: null,
  session: {
    sessionId: remoteKey.sessionId,
    handle: null,
    label: 'Check catalogue preview',
    agent: 'codex',
    presence: 'idle',
    messaging: 'unavailable',
    messageable: false,
    notices: 'pull',
    home: '/demo/orchard-preview',
    roots: [],
    attention: { attentionReason: null, completions: 0 },
    completions: 0,
    limit: null,
    status: 'running',
  },
};
