import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { expect, fn, waitFor } from 'storybook/test';
import { subscribe } from '../../../../../packages/client/bridge';
import type { OpenDoc } from '../../../../../packages/client/editor/docs';
import { SessionBar } from '../../../../../packages/client/sessions/session-bar';
import { CenterPane } from '../../../../../packages/client/shell/center-pane';
import { demoAgents, demoRepos, demoSessions, LONG_TEXT } from '../../../fixtures/base';

import { baseHandlers } from '../../../host/base-handlers';
import type { StoryHostSpec } from '../../../host/story-host';

const session = demoSessions[0];
const group = { group: 1 as const, docs: [], activeDocId: null, previewIds: new Set<string>() };
const doc: OpenDoc = {
  id: 'file:catalogue.md',
  kind: 'file',
  path: `${session.home}/catalogue.md`,
  title: 'catalogue.md',
  sessionId: session.id,
};
const docGroup = { ...group, docs: [doc], activeDocId: doc.id };
const docFile = new Map([
  [
    doc.path,
    {
      path: doc.path,
      content: '# Orchard catalogue\n\nConfirm the new growing regions before publishing.',
      language: 'markdown',
      truncated: false,
      binary: false,
    },
  ],
]);

// The app’s session list normally marks the session exited after the host reports a terminal exit.
function SessionLifecycle(args: React.ComponentProps<typeof CenterPane>) {
  const [sessions, setSessions] = useState(args.sessions);
  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === 'term:exit') {
          setSessions((current) =>
            current.map((item) =>
              item.id === message.sessionId ? { ...item, status: 'exited' } : item,
            ),
          );
        }
      }),
    [],
  );
  return <CenterPane {...args} sessions={sessions} />;
}

const meta = {
  title: 'Components/Shell/Center pane',
  component: CenterPane,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="centercol" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    sessions: [],
    agents: demoAgents,
    repos: demoRepos,
    activeId: undefined,
    layout: {
      groups: [group],
      activeGroup: 1,
      webDocs: [],
    },
    files: new Map(),
    diffs: new Map(),
    onFocusGroup: fn(),
    onSplitRight: fn(),
    editorSplitRatio: 0.5,
    onSplitRatioCommit: fn(),
    onSelectDoc: fn(),
    onCloseDoc: fn(),
    onRelaunch: fn(),
    renderSessionBar: (session, visible, split) => (
      <SessionBar
        split={split}
        sessionId={session.id}
        name={session.name}
        visible={visible}
        onSessionMenu={fn()}
        onPermissions={fn()}
        onOpen={fn()}
        onScheduleMenu={fn()}
      />
    ),
    onMoveTab: fn(),
    reviewRepos: [],
    reviewRepoChanges: undefined,
    reviewRepoGit: undefined,
    reviewFallbackRoot: undefined,
    home: undefined,
    onReviewRequestDiff: fn(),
    onJumpToHunk: fn(),
    onOpenReviewDiff: fn(),
    onReviewGitAction: fn(async () => {}),
    onRetryReviewRepo: fn(),
    onCloseReview: fn(),
    onSetReviewSource: fn(),
    onNewSession: fn(),
    flashTab: null,
    paneTab: 'files',
    explorerCollapsed: false,
    onTogglePanel: fn(),
    onShowChanges: fn(),
    onRetryDiff: fn(),
    onOpenFullDiff: fn(),
    mcpNotConnected: {},
    mcpEnabled: false,
    onOpenMcpSettings: fn(),
    serverState: { state: 'connected' },
    onRetryLaunch: fn(),
    onDiscardLaunch: fn(),
  },
} satisfies Meta<typeof CenterPane>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Empty: Story = {};
export const ChooseAgent: Story = {
  args: { hasDiscoverableAgents: true },
  play: async ({ canvas }) => expect(await canvas.findByText('Choose an agent')).toBeVisible(),
};
export const Terminal: Story = {
  args: { sessions: [session], activeId: session.id, home: session.home },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.xterm-screen')).toBeVisible(), {
      timeout: 10_000,
    });
  },
};
export const MissingWorkingFolder: Story = {
  args: { sessions: [{ ...session, status: 'exited', homeMissing: true }], activeId: session.id },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: /locate/i })).toBeVisible(),
};
export const ExitedBeforeMount: Story = {
  args: { sessions: [{ ...session, status: 'exited' }], activeId: session.id },
  play: async ({ canvas }) => expect(await canvas.findByText('Process exited')).toBeVisible(),
};
export const LongSessionName: Story = {
  args: { sessions: [{ ...session, name: LONG_TEXT }], activeId: session.id, home: session.home },
  play: Terminal.play,
};

export const StaleSession: Story = {
  args: { sessions: [{ ...session, status: 'stale' }], activeId: session.id },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Session not running')).toBeVisible();
    await expect(canvas.getByRole('button', { name: /relaunch/i })).toBeEnabled();
  },
};
export const LaunchRefused: Story = {
  args: {
    sessions: [
      {
        ...session,
        status: 'exited',
        startRefusal: { reason: 'unresolvable', command: 'orchard-agent' },
      },
    ],
    activeId: session.id,
  },
  play: async ({ canvas }) => expect(await canvas.findByText(/orchard-agent/)).toBeVisible(),
};
export const LaunchUnconfirmed: Story = {
  args: {
    ...Terminal.args,
    sessions: [
      {
        ...session,
        runtime: { generation: 2, spawn: 'unconfirmed', reportedStatus: null, lastSize: null },
      },
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Retry launch' })).toBeEnabled();
    await expect(canvas.getByRole('button', { name: 'Discard' })).toBeEnabled();
  },
};
export const LaunchUnconfirmedWhileReconnecting: Story = {
  args: { ...LaunchUnconfirmed.args, serverState: { state: 'reconnecting' } },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Retry launch' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Discard' })).toBeDisabled();
  },
};
export const NewConversation: Story = {
  args: { ...Terminal.args, sessions: [{ ...session, startedNewConversation: true }] },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Started a new conversation')).toBeVisible(),
};
export const ExitedAfterRunning: Story = {
  args: Terminal.args,
  render: (args) => <SessionLifecycle {...args} />,
  parameters: {
    host: {
      on: {
        'term:start': (message, emit) => {
          baseHandlers['term:start']?.(message, emit);
          emit({ type: 'term:exit', sessionId: message.sessionId, code: 0 });
        },
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByText('Process exited')).toBeVisible();
    await expect(canvasElement.querySelector('.termhost .exit-banner')).toBeVisible();
    await expect(canvasElement.querySelector('.termhost .xterm-screen')).toBeVisible();
  },
};
export const DocumentTab: Story = {
  args: {
    ...Terminal.args,
    layout: { groups: [docGroup], activeGroup: 1, webDocs: [] },
    files: docFile,
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByText('Confirm the new growing regions before publishing.'),
    ).toBeVisible(),
};
export const SplitEditorLayout: Story = {
  args: {
    ...Terminal.args,
    layout: { groups: [group, { ...docGroup, group: 2 }], activeGroup: 2, webDocs: [] },
    files: docFile,
  },
  play: async ({ canvas, canvasElement }) => {
    await expect(
      await canvas.findByText('Confirm the new growing regions before publishing.'),
    ).toBeVisible();
    await expect(canvasElement.querySelector('[data-group="1"] .xterm-screen')).toBeVisible();
  },
};
export const SplitTerminals: Story = {
  args: {
    ...Terminal.args,
    sessions: demoSessions.slice(0, 2),
    splitId: demoSessions[1].id,
    onCloseSplit: fn(),
  },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelectorAll('.termhost .xterm-screen')).toHaveLength(2),
    );
  },
};

export const DocumentLoading: Story = {
  args: { ...DocumentTab.args, files: new Map() },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Loading…', undefined, { timeout: 3000 })).toBeVisible(),
};
export const DocumentReadError: Story = {
  args: {
    ...DocumentTab.args,
    files: new Map([
      [
        doc.path,
        {
          path: doc.path,
          language: 'markdown',
          content: '',
          binary: false,
          truncated: false,
          error: 'The catalogue file was removed before it could be read.',
        },
      ],
    ]),
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByText('The catalogue file was removed before it could be read.'),
    ).toBeVisible(),
};
export const WaitingTimedMessage: Story = {
  args: { ...MissingWorkingFolder.args, onOpenTimedMessages: fn() },
  parameters: {
    host: {
      messages: [
        {
          type: 'timer:state',
          offer: null,
          schedules: [
            {
              id: 'catalogue-retry',
              sessionId: session.id,
              message: 'Check the catalogue after relaunch',
              kind: 'once',
              nextAt: Date.parse('2026-01-15T10:10:00Z'),
              maxRepeats: 1,
              firedCount: 0,
              state: 'waiting',
              origin: 'manual',
              createdAt: Date.parse('2026-01-15T09:55:00Z'),
            },
          ],
        },
      ],
    },
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: /1 timed message waiting/ }),
    ).toBeVisible();
  },
};
