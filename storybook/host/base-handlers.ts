import { demoHome, demoSessions } from '../fixtures/base';
import { type StoryEmit, type StoryHandlers, settingsState } from './story-host';

const terminalCapture =
  '\x1b[36mcompass\x1b[0m  \x1b[2mmain\x1b[0m\r\n$ ls -1\r\nREADME.md\r\npackage.json\r\nsrc\r\ntest\r\n\r\n$ ';

const oneWayHandlers = {
  log() {},
  'term:facts'() {},
  'term:resize'() {},
  'term:dispose'() {},
  persistDocs() {},
  watchFiles() {},
  'repo:context'() {},
} satisfies StoryHandlers;

export const messagesWithoutReplies = new Set(Object.keys(oneWayHandlers));

function emitRepoDeltas(ids: readonly string[], emit: StoryEmit) {
  for (const sessionId of ids) emit({ type: 'repoDelta', sessionId, full: true, repos: {} });
}

export const baseHandlers: StoryHandlers = {
  ...oneWayHandlers,
  updateSettings(_, emit) {
    emit(settingsState());
  },
  visible({ ids }, emit) {
    emitRepoDeltas(ids, emit);
  },
  requestProject({ path, sessionId }, emit) {
    emitRepoDeltas(
      sessionId
        ? [sessionId]
        : demoSessions.filter(({ home }) => home === path).map(({ id }) => id),
      emit,
    );
  },
  'changes:subscribe'({ sessionIds }, emit) {
    emitRepoDeltas(sessionIds, emit);
  },
  'mcp:ownerPermissions:get'({ requestId }, emit) {
    emit({ type: 'mcp:ownerPermissions', requestId, page: { permissions: [], nextCursor: null } });
  },
  getReleaseNotes(_, emit) {
    emit({ type: 'releaseNotes', version: '0.1.0', notes: null, showToast: false });
  },
  'network:get'(_, emit) {
    emit({
      type: 'network:state',
      state: {
        machineId: 'demo',
        selfName: 'Demo machine',
        listening: [],
        links: [],
        pairing: null,
        pendingInvite: null,
        machines: [],
      },
    });
  },
  'git:headBlob'({ requestId, path }, emit) {
    emit({
      type: 'git:headBlobResult',
      requestId,
      path,
      headSha: null,
      text: null,
      reason: 'notRepo',
    });
  },
  searchFiles({ root }, emit) {
    emit({ type: 'searchResults', root, results: [] });
  },
  readDir({ path }, emit) {
    emit({
      type: 'dirEntries',
      path,
      entries:
        path === demoHome
          ? [
              { name: 'src', kind: 'dir' },
              { name: 'test', kind: 'dir' },
              { name: 'README.md', kind: 'file' },
              { name: 'package.json', kind: 'file' },
            ]
          : path === `${demoHome}/src`
            ? [
                { name: 'auth.ts', kind: 'file' },
                { name: 'routes.ts', kind: 'file' },
              ]
            : path === `${demoHome}/test`
              ? [{ name: 'auth.test.ts', kind: 'file' }]
              : [],
    });
  },
  'review:loadNotes'({ root }, emit) {
    emit({ type: 'review:notes', root, notes: [] });
  },
  indexProject({ root }, emit) {
    emit({
      type: 'projectFiles',
      root,
      files: [],
      seq: 0,
      total: 0,
      done: true,
      skipped: 0,
      capped: 0,
    });
  },
  'term:start'({ sessionId }, emit) {
    emit({ type: 'term:data', sessionId, data: terminalCapture });
  },
};
