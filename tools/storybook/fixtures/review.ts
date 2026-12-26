import type {
  CommitNode,
  FileDiffDTO,
  GitRef,
  HostToWebview,
  RepoChanges,
  RepoSnapshot,
} from '../../../packages/workspace/protocol';
import type { ReviewNote } from '../../../packages/workspace/review/review-notes';
import { assignLanes } from '../../../packages/workspace/source-control/git-graph-render';
import { rangeKey } from '../../../packages/workspace/source-control/git-range';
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
export const reviewCommit: CommitNode = {
  sha: '6de7f9da80cf0503e51e4ebc3617996432df7182',
  parents: [],
  refs: [
    { kind: 'head', name: 'HEAD' },
    { kind: 'branch', name: 'main' },
  ],
  author: 'Alex',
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
        commits: [reviewCommit],
        layout: assignLanes([reviewCommit]),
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

export const reviewRepo = {
  root: demoHome,
  folder: demoHome,
  name: 'Compass',
  tag: 'home',
} as const;
export const reviewBranch = 'feature/clarify-sign-in-redirect-for-invited-workspace-members';
export const reviewRefs = [
  { kind: 'branch', name: 'main' },
  { kind: 'branch', name: reviewBranch },
] satisfies GitRef[];

export function reviewRefsHost(state: 'ready' | 'empty' | 'loading' | 'error'): StoryHostSpec {
  return {
    on: {
      'git:refs'({ sessionId, repoRoot, requestId }, emit) {
        if (state === 'loading') return;
        emit({
          type: 'git:refsResult',
          sessionId,
          repoRoot,
          // Compare drops a refs reply that doesn't echo its own request (compare-dialog.tsx).
          ...(requestId === undefined ? {} : { requestId }),
          branches: state === 'ready' ? ['main', reviewBranch] : ['main'],
          current: 'main',
          remotes: [],
          tags: [],
          ...(state === 'error' ? { error: 'Could not read repository refs' } : {}),
        });
      },
    },
  };
}

export const reviewDiff = diff;

export const reviewNote: ReviewNote = {
  id: 'note-sign-in-redirect',
  path: 'src/auth.ts',
  side: 'new',
  line: 1,
  anchor: '32a917ba',
  snippet: "export const redirectAfterSignIn = '/dashboard';",
  body: 'Should invited members land on the dashboard before accepting their invitation?',
  createdAt: '2026-01-15T09:00:00Z',
};

export const reviewChanges: RepoChanges = {
  root: demoHome,
  name: reviewRepo.name,
  tag: 'home',
  changes: [
    { path: 'src/auth.ts', kind: 'M', added: 1, removed: 1, staged: false },
    {
      path: 'docs/workspace-administration/invitation-and-sign-in-redirect-troubleshooting.md',
      kind: 'A',
      added: 24,
      removed: 0,
      staged: true,
    },
  ],
  lines: true,
  refreshedAt: Date.parse('2026-01-15T10:00:00Z'),
};

export const reviewFiles = reviewChanges.changes.map((change) => ({
  ...change,
  repoRoot: reviewChanges.root,
}));

export function commitFilesHost(state: 'ready' | 'empty' | 'loading' | 'error'): StoryHostSpec {
  return {
    on: {
      'git:commitDiff'({ sessionId, root, sha, requestId }, emit) {
        if (state === 'loading') return;
        emit({
          type: 'git:commitDiffResult',
          sessionId,
          root,
          sha,
          requestId,
          files: state === 'ready' ? [{ ...reviewDiff, path: 'src/auth.ts' }] : [],
          ...(state === 'error' ? { error: 'Could not read the commit files.' } : {}),
        });
      },
    },
  };
}

export function reviewHistoryHost(state: 'ready' | 'empty' | 'loading' | 'error'): StoryHostSpec {
  const refs = reviewRefsHost(state);
  return {
    on: {
      ...refs.on,
      ...commitFilesHost(state).on,
      'git:history'({ sessionId, repoRoot, requestId }, emit) {
        if (state === 'loading') return;
        const commits = state === 'ready' ? [reviewCommit] : [];
        emit({
          type: 'git:historyResult',
          sessionId,
          repoRoot,
          requestId,
          commits,
          layout: assignLanes(commits),
          hasMore: false,
          state: state === 'ready' ? 'ok' : state,
        });
      },
      'git:resolveRange'(request, emit) {
        emit({
          ...request,
          type: 'git:resolveRangeResult',
          ...(state === 'ready'
            ? {
                base: { kind: 'branch', ref: 'main' },
                head: { kind: 'commit', sha: reviewCommit.sha, subject: reviewCommit.subject },
              }
            : { error: 'No comparison range available' }),
        });
      },
    },
  };
}

/** Refs load and history doesn't, as when `git log` alone hits its deadline. */
export const reviewHistoryFailedHost: StoryHostSpec = {
  on: { ...reviewHistoryHost('error').on, ...reviewRefsHost('ready').on },
};

export function reviewArtwork(edition: 'original' | 'revised') {
  const color = edition === 'original' ? '#216869' : '#284782';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240">
  <rect width="400" height="240" rx="24" fill="${color}"/>
  <circle cx="200" cy="99" r="46" fill="none" stroke="#fff6da" stroke-width="3"/>
  <path d="M219 75 209 107 181 123 191 91Z" fill="#fff6da"/>
  <text x="200" y="183" fill="#fff6da" text-anchor="middle" font-family="sans-serif" font-size="24">COMPASS</text>
</svg>`;
  return {
    mime: 'image/svg+xml',
    dataUrl: `data:image/svg+xml;base64,${btoa(svg)}`,
    bytes: svg.length,
  };
}

export const reviewImagePath = '/demo/compass/assets/workspace-sign-in-branding.svg';
export const reviewImageDiff: FileDiffDTO = {
  path: reviewImagePath,
  head: '',
  work: '',
  binary: true,
  image: { head: reviewArtwork('original'), work: reviewArtwork('revised'), status: 'modified' },
};

export function rangeFilesHost(state: 'ready' | 'empty' | 'loading' | 'error'): StoryHostSpec {
  return {
    on: {
      'git:rangeDiff'({ sessionId, base, head, requestId, repoRoot }, emit) {
        if (state === 'loading') return;
        emit({
          type: 'git:rangeDiffResult',
          sessionId,
          requestId,
          repoRoot,
          key: rangeKey(base, head),
          files: state === 'ready' ? [{ ...reviewDiff, path: 'src/auth.ts' }] : [],
          ...(state === 'error' ? { error: 'Unknown ref: feature/removed-redirect' } : {}),
        });
      },
    },
  };
}
