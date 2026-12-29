import { expect, expectTypeOf, it } from 'vitest';
import { EMIT_RULES } from '../../packages/workspace/contracts/host-rules';
import type { HostToWebview } from '../../packages/workspace/protocol';

type Type = HostToWebview['type'];
type Unnumbered = {
  [T in Type]: Extract<HostToWebview, { type: T }> extends { requestId: unknown } ? never : T;
}[Type];

/** Sent as something happens, so the last one to arrive is the newest. None answers a request. */
const EVENTS = [
  'activateSession',
  'appCommand',
  'config:changed',
  'fileChanged',
  'fileIndexChanged',
  'fs:nativeDragState',
  'fsChanged',
  'html:guestKey',
  'html:networkBlocked',
  'library:state',
  'lsp:status',
  'lsp:trust',
  'mcp:activityRecorded',
  'mcp:ask',
  'mcp:askClosed',
  'mcp:asksSnapshot',
  'mcp:codexPostureChanged',
  'mcp:state',
  'menu:command',
  'openFileInEditor',
  'osOpen:picker',
  'permissions:changed',
  'repoDelta',
  'review:marks',
  'server:state',
  'session:attachTimedOut',
  'showNeedsYou',
  'state',
  'suppressAutoSwitch',
  'term:attach-complete',
  'term:control',
  'term:data',
  'term:exit',
  'term:size',
  'timer:fired',
  'timer:state',
  'updateStatus',
  'web:openTab',
  'win:list',
  'window:fullScreen',
  'window:sidebarInit',
] as const satisfies readonly Unnumbered[];

/** Answers that can go without a request number, and what keeps an older one from replacing a newer one. */
const ANSWERS = {
  dirEntries: '`asked`, and the Engine sends no older list after a newer one',
  error: 'only shown, never kept',
  fileContent: '`asked`, and the Engine sends no older content after a newer one',
  fileDiff: 'the client has one read of a diff under way at a time',
  'git:blameResult': '`asked`',
  'git:historyResult': 'the client always gives a request number and drops all but the last',
  'git:refsResult': 'the compare dialog gives a request number; the branch menu acts by name',
  'git:switchResult': 'one switch of a repository at a time',
  pathExistsResult: 'read once by the one who asked',
  'plan:comments':
    'the Engine reads again when they were written while it read, and writes one at a time',
  'plan:doc': 'the Engine reads again when the plan was written while it read',
  'plan:error': 'only shown, never kept',
  projectFiles: 'the Engine has one index of a session under way at a time',
  releaseNotes: 'the notes of one version stay the same',
  restoreDocs: 'asked for once by each page, as it starts',
  'review:notes': 'the Engine reads and sends them in one go, so they arrive as they were read',
  searchResults: 'the Engine drops all but the last search of a folder',
  'timer:error': 'only shown, never kept',
  validateCommitsResult: 'a commit that exists goes on existing',
} satisfies Partial<Record<Unnumbered, string>>;

it('every answer has a request number, or something else that keeps it in order', () => {
  // A new message fails here: give it a `requestId`, or say above what keeps an older one from replacing a newer one.
  expectTypeOf<Exclude<Unnumbered, (typeof EVENTS)[number] | keyof typeof ANSWERS>>().toBeNever();
  const events: readonly string[] = EVENTS;
  const answers = Object.entries(EMIT_RULES).flatMap(([type, { to }]) =>
    to === 'reply' ? [type] : [],
  );
  expect(answers.filter((type) => events.includes(type))).toEqual([]);
});
