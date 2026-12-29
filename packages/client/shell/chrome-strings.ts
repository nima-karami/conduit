// User-facing strings for the header, right panel, status bar and update toast: one place for
// the future i18n seam (docs/specs/archive/2026-11-02-sidebar-agent-tree.md §9).

import { attentionChipLabel } from '@conduit/workspace/attention';
import type { RightPaneTab } from '@conduit/workspace/settings';

const count = (n: number): string => n.toLocaleString();
const noun = (n: number, one: string, many: string): string =>
  `${count(n)} ${n === 1 ? one : many}`;
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 0 });

/** A finite 0–100 value; anything else is today's zero fallback (spec §7 floating updates). */
export function clampPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)));
}

export const CHROME_STR = {
  wordmark: 'Conduit',
  devTitle: "Development build — isolated 'Conduit (dev)' profile",
  back: 'Back',
  forward: 'Forward',
  settingsBack: 'Back to Conduit',
  search: 'Search sessions, agents, files',
  searchPlaceholder: 'Search sessions, agents, files…',
  minimize: 'Minimize',
  maximize: 'Maximize',
  restore: 'Restore',
  close: 'Close',
  /** The picture's name while signed out. */
  you: 'You',
  settingsItem: 'Settings',
  settingsSections: 'All settings',
  settingsTip: (combo: string | undefined) => (combo ? `Settings (${combo})` : 'Settings'),
  signIn: 'Sign in',
  signOut: 'Sign out',
  agentLoading: (name = 'The agent') => `${name} is still loading`,
  page: {
    roles: 'Roles',
    activity: 'Activity',
    changes: 'Changes',
    history: 'History',
    machines: 'Machines',
    friction: 'Friction',
  },
  view: {
    files: 'Files',
    changes: 'Changes',
    messages: 'Messages',
  } satisfies Record<RightPaneTab, string>,
  changesBadge: (n: number) => noun(n, 'change', 'changes'),
  messagesBadge: (unread: number, urgent: number) => {
    const total = noun(unread, 'unread message', 'unread messages');
    return urgent > 0 ? `${total}, ${noun(urgent, 'urgent message', 'urgent messages')}` : total;
  },
  panelGroup: 'Side panel',
  searchInFiles: 'Search in files',
  filesMenu: 'More for Files',
  refreshFiles: 'Refresh files',
  newInFiles: 'New file or folder',
  newFile: 'New file',
  newFolder: 'New folder',
  attachDirectory: 'Attach directory…',
  statusBar: 'Session status',
  blockedStatus: (name: string, text: string) => `${name}: "\u2068${text}\u2069"`,
  agentSays: (text: string) => `Agent says: \u2068${text}\u2069`,
  machine: 'This computer',
  worktree: 'worktree',
  agents: (n: number) => noun(n, 'agent', 'agents'),
  /** The footer button's name is the chip's own copy, so the two can never disagree. */
  needYou: (n: number) => attentionChipLabel(n) ?? '',
  commands: (combo: string) => `${combo} commands`,
  update: {
    whatsNew: "What's new",
    loadImage: (host: string, alt: string | undefined) =>
      `Load image from ${host}${alt ? ` — ${alt}` : ''}`,
    imageUnavailable: 'Image unavailable',
    title: (version: string) => `What's new in v${version}`,
    current: (version: string) => `you have v${version}`,
    updated: (version: string) => `Updated to v${version}`,
    fullNotes: 'Full notes on GitHub',
    allNotes: 'All release notes',
    later: 'Later',
    statusDownloading: (value: number) => `Updating · ${percent.format(value / 100)}`,
    statusReady: 'Update ready',
    updating: (version: string | undefined) => `Updating to v${version ?? '?'}…`,
    ready: (version: string | undefined) => `v${version ?? '?'} ready`,
    relaunch: 'Relaunch to update',
    dismiss: 'Dismiss update',
    download: 'Update download',
    percent: (value: number) => percent.format(value / 100),
    unsupported: "Updates aren't available in this build.",
    refused: (version: string | undefined) =>
      `macOS refused the update${version ? ` to v${version}` : ''}. Your installed version still works.`,
    installFailed: (version: string | undefined) =>
      `Couldn't install the update${version ? ` to v${version}` : ''}.`,
    checkFailed: 'Check failed',
    releasesPage: 'Releases page',
    channel: 'Versions',
    stable: 'Stable',
    preview: 'Preview',
    previewHint: 'Something may break.',
    noPreview: 'No Preview yet',
    notReady: (version: string) =>
      `Preview ${version.split('-preview.')[1] ?? version} isn't ready for this system yet`,
    previewKept: 'You keep this Preview.',
    goingBack: 'How to return to Stable',
    willInstall: (version: string) =>
      `macOS already has v${version} and still installs it when you quit Conduit.`,
  },
  settings: {
    osAttention: (mac: boolean) =>
      `${mac ? 'Dock bounce' : 'Taskbar flash'} and system notification when a session completes while the window is not focused`,
    notificationsBlocked: 'Blocked in this browser',
    menuBarIcon: 'Show in menu bar',
    menuBarIconDesc: 'Conduit’s icon, with the number of requests that need you',
  },
  releaseNotes: {
    tab: 'Release notes',
    versions: 'Versions',
    installed: 'Installed',
    unpublished: 'Not published',
    unpublishedTitle: 'This version was tagged but never shipped; its changes are in the next one.',
    onGitHub: 'View on GitHub',
    failed: 'Couldn’t load the release notes.',
    empty: 'This build has no release notes.',
    noBody: 'No notes for this version.',
    retry: 'Retry',
  },
};
