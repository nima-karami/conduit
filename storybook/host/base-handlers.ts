import type { StoryHandlers } from './story-host';

const terminalCapture =
  '\x1b[36mcompass\x1b[0m  \x1b[2mmain\x1b[0m\r\n$ ls -1\r\nREADME.md\r\npackage.json\r\nsrc\r\n\r\n$ ';

export const baseHandlers: StoryHandlers = {
  log() {},
  visible() {},
  'term:facts'() {},
  'term:resize'() {},
  'term:dispose'() {},
  updateSettings() {},
  persistDocs() {},
  watchFiles() {},
  requestProject() {},
  'changes:subscribe'() {},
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
  readDir({ path }, emit) {
    emit({
      type: 'dirEntries',
      path,
      entries: [
        { name: 'src', kind: 'dir' },
        { name: 'README.md', kind: 'file' },
        { name: 'package.json', kind: 'file' },
      ],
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
