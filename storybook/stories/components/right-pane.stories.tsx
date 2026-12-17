import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import type { ChangesModel } from '../../../src/changes-view-model';
import { RightPane } from '../../../webview/components/right-pane';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { WorkbenchChromeProvider } from '../../../webview/workbench-chrome-state';
import {
  chrome,
  fileActions,
  filesHost,
  offlineRemoteSession,
  shellFolders,
  shellSession,
} from '../../fixtures/shell';

function RightPaneStory(args: Omit<React.ComponentProps<typeof RightPane>, 'mcp'>) {
  return <RightPane {...args} mcp={useConduitMcp()} />;
}
const noRepos: ChangesModel = { kind: 'no-repos' };
const meta = {
  title: 'Components/Shell/Right pane',
  component: RightPane,
  parameters: { host: filesHost(), chrome },
  decorators: [
    (Story, { parameters }) => (
      <WorkbenchChromeProvider value={parameters.chrome}>
        <div style={{ width: 350, height: 580, display: 'flex' }}>
          <Story />
        </div>
      </WorkbenchChromeProvider>
    ),
  ],
  render: (args: React.ComponentProps<typeof RightPaneStory>) => <RightPaneStory {...args} />,
  args: {
    ...fileActions,
    sessionId: shellSession.id,
    sections: shellFolders.slice(0, 1),
    rowChanges: new Map(),
    osDropSeam: false,
    changesModel: noRepos,
    reviewRepoChanges: undefined,
    onOpenMatch: fn(),
    onDeleteFiles: fn(),
    onFileRenamed: fn(),
    onReviewScope: fn(),
    reviewMode: false,
    activeTarget: null,
    sessions: [shellSession],
    spaceNames: new Map(),
    sidebarSelection: { kind: 'all' },
    sidebarSpaceName: null,
    selectedAgentHandle: null,
    messagesFilterHandle: null,
    onMessagesFilterHandleChange: fn(),
    onOpenSettings: fn(),
    reviewTitle: 'Review changes',
    onReview: fn(),
    onRefresh: fn(),
    onRetryRepo: fn(),
    onSetView: fn(),
    onOpenDiff: fn(),
    onAction: fn(async () => {}),
    onChangeContextMenu: fn(),
    onRepoHeadContextMenu: fn(),
    onRepoContext: fn(),
    onPickActiveRepo: fn(),
    renderChip: () => null,
  },
} satisfies Meta<typeof RightPane>;
export default meta;

type Story = StoryObj<Pick<typeof meta, 'args' | 'render'>>;
export const Files: Story = {
  play: async ({ canvas }) => expect(await canvas.findByText('catalogue.md')).toBeVisible(),
};
export const NoSession: Story = { args: { sessionId: undefined, sections: [] } };
export const ChangesLoading: Story = {
  args: { changesModel: { kind: 'detecting' } },
  parameters: { chrome: { ...chrome, rightTab: 'changes' } },
};
export const ChangesEmpty: Story = { parameters: { chrome: { ...chrome, rightTab: 'changes' } } };
export const NeedsYou: Story = { parameters: { chrome: { ...chrome, rightTab: 'needs' } } };
export const Messages: Story = { parameters: { chrome: { ...chrome, rightTab: 'messages' } } };

export const ChangesWithoutSession: Story = {
  args: { sessionId: undefined, changesModel: { kind: 'no-session' } },
  parameters: { chrome: { ...chrome, rightTab: 'changes' } },
};

export const RemoteFilesOffline: Story = { args: { remote: offlineRemoteSession } };
export const RemoteChangesOffline: Story = {
  args: { remote: offlineRemoteSession },
  parameters: { chrome: { ...chrome, rightTab: 'changes' } },
};

export const ReviewNavigatorEmpty: Story = {
  args: { reviewMode: true },
  parameters: ChangesEmpty.parameters,
};
