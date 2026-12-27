// Every string of the 12c banner and the 12d missing-home state, and the banner's action model
// (mf-live-edits spec §2.2, §2.6, §3.3). No i18n layer exists; keep strings here, not in JSX.

import { plural } from '@conduit/ui/count';
import type { AgentScopeReason } from '@conduit/workspace/add-dir-delivery';
import type { ResumeRefusalReason } from '@conduit/workspace/contracts/agent-identity';
import { split } from '@conduit/workspace/contracts/machine-id';
import { sessionNameFromPath } from '@conduit/workspace/session-name';
import type { AgentScopeView } from '@conduit/workspace/types';

/** 'name' renders in a truncating span; the full paths live in the message's title. */
export type CopySegment = { kind: 'text' | 'name'; text: string };
export interface BannerCopy {
  segments: CopySegment[];
  title: string;
  second?: CopySegment[];
}

const text = (t: string): CopySegment => ({ kind: 'text', text: t });
const name = (p: string): CopySegment => ({ kind: 'name', text: sessionNameFromPath(p) });

function folders(paths: readonly string[], pairOk: boolean): CopySegment[] {
  if (paths.length === 1) return [name(paths[0])];
  if (paths.length === 2 && pairOk) return [name(paths[0]), text(' and '), name(paths[1])];
  return [name(paths[0]), text(` and ${plural(paths.length - 1, 'more folder')}`)];
}

export function bannerCopy(view: AgentScopeView): BannerCopy {
  const title = [...view.unseen, ...view.stillSeen].join('\n');
  if (view.unseen.length === 0) {
    return {
      segments: [
        text('claude can still see '),
        ...folders(view.stillSeen, false),
        text(' until it restarts'),
      ],
      title,
    };
  }
  // Pasted, not submitted: the user's Enter in claude is what adds it (spec §2.3).
  const segments = view.pasted
    ? [text('Press Enter in claude to add '), name(view.pasted)]
    : [text("claude can't see "), ...folders(view.unseen, true), text(' yet')];
  if (view.stillSeen.length === 0) return { segments, title };
  return {
    segments,
    title,
    second: [
      text('It can still see '),
      ...folders(view.stillSeen, false),
      text(' until it restarts.'),
    ],
  };
}

export type BannerPrimary = 'addDir' | 'restart' | null;
export interface BannerActions {
  showAddDir: boolean;
  addDirDisabled: boolean;
  showRestart: boolean;
  primary: BannerPrimary;
}

export function bannerActions(
  view: AgentScopeView,
  o: { busy: boolean; homeMissing: boolean },
): BannerActions {
  const showAddDir = view.unseen.length > 0 && view.typeable.length > 0;
  // The host refuses a restart without a home, so the banner never offers one.
  const showRestart = !o.homeMissing;
  const primary: BannerPrimary = showAddDir ? 'addDir' : showRestart ? 'restart' : null;
  return { showAddDir, addDirDisabled: o.busy, showRestart, primary };
}

export const ADD_DIR_LABEL = 'Run /add-dir';
export const RESTART_LABEL = 'Restart claude';
export const RESTART_CONFIRM_LABEL = 'Restart';
export const CANCEL_LABEL = 'Cancel';
export const DISMISS_LABEL = 'Dismiss';
export const ADD_DIR_BUSY_TITLE = "claude is working — try again when it's idle";
export const RESTART_CONFIRM = 'Restart claude? This conversation ends.';
const ADD_DIR_FAILED = "Couldn't type /add-dir — claude isn't running";
const ADD_DIR_NOT_READY = "claude isn't ready for input yet — try again in a moment";

/** null = silent: the UI never offers these, so they are races (log only, spec §3.3). */
export function agentScopeToast(reason: AgentScopeReason): string | null {
  switch (reason) {
    case 'busy':
      return ADD_DIR_BUSY_TITLE;
    case 'notReady':
      return ADD_DIR_NOT_READY;
    case 'writeFailed':
    case 'notRunning':
      return ADD_DIR_FAILED;
    default:
      return null;
  }
}

export const MISSING_HOME_TITLE = 'Home folder not found';
export const LOCATE_LABEL = 'Locate…';
/** The folder name is its own segment so it can truncate inside the button. */
export function asHomeSegments(folder: string): CopySegment[] {
  return [text('Use '), { kind: 'name', text: folder }, text(' as home')];
}
export function asHomeLabel(folder: string): string {
  return asHomeSegments(folder)
    .map((s) => s.text)
    .join('');
}
export function asHomeFailedToast(folder: string): string {
  return `Couldn't make ${folder} the home folder`;
}

/** A path as its own machine writes it: no machine prefix, Windows separators however stored (QA F6). */
export function nativePath(path: string): string {
  const p = split(path).id;
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('//') ? p.replace(/\//g, '\\') : p;
}

export const CANT_START_TITLE = "Can't start";
export const RELAUNCH_LABEL = '↻ Relaunch';
/** The command is its own segment, set in mono. */
export function notFoundSegments(command: string): CopySegment[] {
  return [{ kind: 'name', text: command }, text(" wasn't found")];
}

export const resumeRefusalMessage: Record<ResumeRefusalReason, string> = {
  'resume-reference-missing': 'Conduit has no saved conversation ID for this session.',
  'resume-reference-invalid': 'The saved conversation ID is invalid.',
  'resume-unsupported': 'This agent launcher does not support resuming a saved conversation.',
  'resume-scope-mismatch': 'This conversation was saved in a different folder or agent profile.',
  'resume-conversation-missing': 'The agent could not find the saved conversation.',
  'resume-check-unavailable': 'Conduit could not check the saved conversation.',
  'resume-argv-conflict': 'This launcher already includes a conversation option.',
  'resume-unconfirmed': 'The agent did not confirm that it resumed the saved conversation.',
};
