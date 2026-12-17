import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { CenterPane } from '../../../webview/components/center-pane';
import { SessionBar } from '../../../webview/components/session-bar';
import { IconDoc } from '../../../webview/icons';
import { demoAgents, demoRepos, demoSessions, LONG_TEXT } from '../../fixtures/base';

const session = demoSessions[0];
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
      groups: [{ group: 1, docs: [], activeDocId: null, previewIds: new Set() }],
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
    renderSessionBar: (session, visible) => (
      <SessionBar
        sessionId={session.id}
        name={session.name}
        icon={<IconDoc size={14} />}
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
    onCloseReview: fn(),
    onSetReviewSource: fn(),
    onNewSession: fn(),
    renderConnection: () => null,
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
export const Stopped: Story = {
  args: { sessions: [{ ...session, status: 'exited' }], activeId: session.id },
  play: async ({ canvas }) => expect(await canvas.findByText('Process exited')).toBeVisible(),
};
export const LongSessionName: Story = {
  args: { sessions: [{ ...session, name: LONG_TEXT }], activeId: session.id, home: session.home },
  play: Terminal.play,
};
