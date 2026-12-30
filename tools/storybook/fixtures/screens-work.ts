import { expect, userEvent, waitFor, within } from 'storybook/test';
import { emptyPolicyUi, type McpUiState } from '../../../packages/workspace/conduit-mcp/ui-types';
import type {
  FileContentDTO,
  FileDiffDTO,
  HostToWebview,
  RepoSnapshot,
} from '../../../packages/workspace/protocol';
import { baseHandlers } from '../host/base-handlers';
import type { StoryHandlers, StoryHostSpec } from '../host/story-host';
import { connected, demoActiveSessionId, demoHome, demoSessions, stateMessage } from './base';
import { reviewChanges, reviewRepo } from './review';

// The Editor, Settings and the right pane's views are downloaded when they are first shown.
export const DOWNLOADED = { timeout: 15_000 };

const activeSession = demoSessions.find(({ id }) => id === demoActiveSessionId);
if (!activeSession) throw new Error('The active demo session is missing');
const session = activeSession;

export function workHost(
  options: {
    on?: StoryHandlers;
    snapshot?: RepoSnapshot | null;
    mcp?: McpUiState;
    missingHome?: boolean;
    /** A second folder of the session, a repository too. */
    attached?: string;
  } = {},
): StoryHostSpec {
  const { snapshot, attached } = options;
  const folders = attached ? [demoHome, attached] : [demoHome];
  const delta = (sessionId: string): Extract<HostToWebview, { type: 'repoDelta' }> => ({
    type: 'repoDelta',
    sessionId,
    full: true,
    repos:
      snapshot && sessionId === demoActiveSessionId
        ? Object.fromEntries(folders.map((folder) => [folder, snapshot]))
        : {},
  });
  return {
    on: {
      ready(_, emit) {
        emit(
          stateMessage({
            sessions: [
              {
                ...session,
                id: demoActiveSessionId,
                home: demoHome,
                roots: attached ? [attached] : [],
                homeMissing: options.missingHome,
                repos: folders.map((folder) => ({
                  ...reviewRepo,
                  root: folder,
                  name: folder.slice(folder.lastIndexOf('/') + 1),
                  folder,
                  tag: folder === demoHome ? 'home' : 'attached',
                })),
                activeRepoRoot: demoHome,
                repoGit: Object.fromEntries(
                  folders.map((folder) => [folder, { kind: 'branch', branch: 'main' }]),
                ),
                mcpHandle: 'orchard-1',
              },
            ],
          }),
        );
        emit(connected());
        if (options.mcp) emit({ type: 'mcp:state', state: options.mcp });
      },
      ...(snapshot !== undefined
        ? ({
            visible({ ids }, emit) {
              for (const id of ids) emit(delta(id));
            },
            'changes:subscribe'({ sessionIds }, emit) {
              for (const id of sessionIds) emit(delta(id));
            },
            requestProject({ sessionId }, emit) {
              emit(delta(sessionId ?? demoActiveSessionId));
            },
          } satisfies StoryHandlers)
        : {}),
      ...options.on,
    },
  };
}

export async function openNeedsYou(page: HTMLElement) {
  await userEvent.click(await within(page).findByRole('button', { name: /^Needs you/ }));
}

/** The pane is closed until a person picks one of its views; a closed one keeps the view's name. */
export async function openRight(page: HTMLElement, name: 'Files' | 'Changes' | 'Messages') {
  const view = `button[data-right-view="${name.toLowerCase()}"]`;
  const toggle = await waitFor(() => {
    const button = page.querySelector<HTMLButtonElement>(view);
    if (!button) throw new Error(`The ${name} button has not appeared`);
    return button;
  }, DOWNLOADED);
  if (toggle.getAttribute('aria-pressed') !== 'true') await userEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
}

export function openDocument(path: string) {
  return async (page: HTMLElement) => {
    await openRight(page, 'Files');
    const parts = path.slice(demoHome.length + 1).split('/');
    let current = demoHome;
    for (const name of parts) {
      current = `${current}/${name}`;
      const row = await waitFor(() => {
        const item = page.querySelector<HTMLElement>(
          `#right-pane [role="treeitem"][data-path="${CSS.escape(current)}"]`,
        );
        if (!item) throw new Error(`The file tree has not shown ${current}`);
        return item;
      });
      await userEvent.click(row);
    }
  };
}

export function documentHost(path: string, doc: FileContentDTO | null): StoryHostSpec {
  return workHost({
    on: {
      readDir(message, emit) {
        if (!path.startsWith(`${message.path}/`)) {
          baseHandlers.readDir?.(message, emit);
          return;
        }
        const remainder = path.slice(message.path.length + 1);
        const [name, ...children] = remainder.split('/');
        emit({
          type: 'dirEntries',
          path: message.path,
          entries: [{ name, kind: children.length ? 'dir' : 'file' }],
        });
      },
      readFile(message, emit) {
        if (message.path === path && doc) emit({ type: 'fileContent', doc });
      },
    },
  });
}

export function missingDocument(file: FileContentDTO): FileContentDTO {
  return {
    path: file.path,
    language: file.language,
    binary: false,
    truncated: false,
    content: '',
    error: 'This file no longer exists. It was moved or deleted.',
  };
}

export const workSnapshot: RepoSnapshot = {
  changes: reviewChanges.changes,
  lines: reviewChanges.lines,
  refreshedAt: reviewChanges.refreshedAt,
};

export function diffHost(doc: FileDiffDTO | null, deleted = false): StoryHostSpec {
  return workHost({
    snapshot: deleted
      ? {
          ...workSnapshot,
          changes: [{ path: 'src/auth.ts', kind: 'D', added: 0, removed: 1, staged: false }],
        }
      : workSnapshot,
    on: {
      readDiff(message, emit) {
        if (doc) emit({ type: 'fileDiff', doc, base: message.base, side: message.side });
      },
    },
  });
}

export async function openChangedFile(page: HTMLElement) {
  await openRight(page, 'Changes');
  const label = await within(page).findByText('auth.ts', { selector: '#right-pane .change__file' });
  await userEvent.click(label);
}

const createdAt = '2026-01-15T09:58:00Z';

export const workMcpState: McpUiState = {
  native: {},
  enabled: true,
  storeError: null,
  loading: false,
  sessions: {},
  threads: [],
  attention: [],
  youUnread: 0,
  youUrgent: 0,
  youUnreadByThread: [],
  switchable: [],
  notConnected: {},
  awaitingApproval: [],
  waitingAsks: 0,
  requests: {
    open: [],
    ended: [],
  },
  policy: emptyPolicyUi(),
};

/** The host lists a badge for the picked agent; Messages waits for its handle. */
export const messagingMcpState: McpUiState = {
  ...workMcpState,
  sessions: {
    [demoActiveSessionId]: {
      handle: 'orchard-1',
      unread: 0,
      urgent: 0,
      paused: false,
      unavailable: null,
      connected: true,
      gate: null,
    },
  },
};

export const orchardThread: McpUiState['threads'][number] = {
  threadId: 'catalogue-preview',
  subject: 'Orchard catalogue preview',
  firstLine: 'The new catalogue is ready to review.',
  participants: ['orchard-1', 'you'],
  topPriority: 'normal',
  lastAt: createdAt,
  messageCount: 1,
  unreadFor: ['you'],
  paused: false,
  unreadForYou: true,
};

export const orchardRequest: McpUiState['requests']['open'][number] = {
  id: 'check-catalogue',
  origin: 'orchard-demo',
  source: 'agent',
  kind: 'confirm',
  requester: 'orchard-1',
  session: demoActiveSessionId,
  space: 'compass',
  lead: null,
  machine: 'Local',
  title: 'Publish the orchard catalogue?',
  body: 'The preview now includes the latest harvest totals.',
  options: [],
  multi: false,
  draft: null,
  thread: null,
  messageId: null,
  blocked: 'question',
  priority: 'normal',
  createdAt,
  expiresAt: null,
  default: null,
  contentKey: 'publish-orchard',
  state: 'open',
  endedAt: null,
  answer: null,
  withdrawnBy: null,
  withdrawReason: null,
  supersededBy: null,
  deliveredAt: null,
  permission: null,
  waiting: true,
  waitingUntil: '2026-01-15T10:05:00Z',
};

export function showDocumentNotice(text: string | RegExp) {
  return async (page: HTMLElement) => {
    await within(page).findByText(text, {
      selector: '.docpanel .viewer__notice, .docpanel .viewer__notice > div',
    });
  };
}

/** Waits for the document that is still on its way, by what is said to a screen reader. */
export function showDocumentWaiting(label: string) {
  return async (page: HTMLElement) => {
    await within(page).findByText(
      label,
      { selector: '.docpanel .still-water + [role="status"]' },
      { timeout: 3000 },
    );
  };
}

export async function showTruncatedDocumentBanner(page: HTMLElement) {
  await within(page).findByText('Large file — showing the first 2 MB, read-only.', {
    selector: '.docpanel .viewer__banner[role="note"]',
  });
}
