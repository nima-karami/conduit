import { assignLanes } from '../../src/git-graph-render';
import type { CommitNode, FileDiffDTO, HostToWebview, RepoSnapshot } from '../../src/protocol';
import { baseHandlers } from '../host/base-handlers';
import type { StoryHandlers, StoryHostSpec } from '../host/story-host';
import { connected, demoActiveSessionId, demoHome, demoSessions, stateMessage } from './base';

const path = `${demoHome}/src/auth.ts`;
const diff: FileDiffDTO = {
  path,
  head: "export const redirectAfterSignIn = '/home';\n",
  work: "export const redirectAfterSignIn = '/dashboard';\n",
  binary: false,
};

export const reviewSubject = 'Add sign-in redirect';
const commit: CommitNode = {
  sha: '6de7f9da80cf0503e51e4ebc3617996432df7182',
  parents: [],
  refs: [
    { kind: 'head', name: 'HEAD' },
    { kind: 'branch', name: 'main' },
  ],
  author: 'Alex Rivera',
  date: Date.parse('2026-01-15T09:00:00Z') / 1000,
  subject: reviewSubject,
};

export function reviewHost(state: 'populated' | 'empty' | 'loading'): StoryHostSpec {
  const snapshot: RepoSnapshot = {
    changes:
      state === 'populated'
        ? [{ path: 'src/auth.ts', kind: 'M', added: 1, removed: 1, staged: false }]
        : [],
    lines: true,
    refreshedAt: Date.parse('2026-01-15T10:00:00Z'),
  };
  function repoDelta(sessionId: string): Extract<HostToWebview, { type: 'repoDelta' }> {
    return {
      type: 'repoDelta',
      sessionId,
      full: true,
      repos: sessionId === demoActiveSessionId ? { [demoHome]: snapshot } : {},
    };
  }

  const on: StoryHandlers = {
    ready(_, emit) {
      emit(
        stateMessage({
          sessions: demoSessions.map((session) =>
            session.id === demoActiveSessionId
              ? {
                  ...session,
                  repoGit: {
                    [demoHome]: { kind: 'branch', branch: 'main', dirty: state === 'populated' },
                  },

                  repos: [{ root: demoHome, folder: demoHome, name: '.', tag: 'home' }],
                }
              : session,
          ),
        }),
      );
      emit(connected());
      emit({ type: 'review:marks', repos: [] });
    },
    visible({ ids }, emit) {
      for (const id of ids) emit(repoDelta(id));
    },
    requestProject({ sessionId }, emit) {
      emit(repoDelta(sessionId ?? demoActiveSessionId));
    },
    'changes:subscribe'({ sessionIds }, emit) {
      for (const id of sessionIds) emit(repoDelta(id));
    },
    'term:start'(message, emit) {
      baseHandlers['term:start']?.(message, emit);
      if (message.sessionId === demoActiveSessionId) {
        // An interactive agent can accept Review's multiline handoff.
        emit({ type: 'term:data', sessionId: message.sessionId, data: '\x1b[?2004h' });
      }
    },
    readDiff(message, emit) {
      emit({ type: 'fileDiff', doc: diff, base: message.base, side: message.side });
    },
    'git:history'(message, emit) {
      emit({
        type: 'git:historyResult',
        sessionId: message.sessionId,
        requestId: message.requestId,
        repoRoot: message.repoRoot,
        commits: [commit],
        layout: assignLanes([commit]),
        hasMore: false,
        state: 'ok',
      });
    },
    'git:commitDiff'() {
      // Keep the selected commit in flight so the real Review preload state stays visible.
    },
  };
  return { on };
}
