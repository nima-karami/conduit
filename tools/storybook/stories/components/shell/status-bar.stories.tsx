import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { StatusBar } from '../../../../../packages/client/shell/status-bar';
import { WorkbenchChromeProvider } from '../../../../../packages/client/shell/workbench-chrome-state';
import { LONG_TEXT } from '../../../fixtures/base';
import { chrome, shellSession } from '../../../fixtures/shell';

const meta = {
  title: 'Components/Shell/Status bar',
  component: StatusBar,
  parameters: {
    layout: 'fullscreen',
    chrome: {
      ...chrome,
      status: { ...chrome.status, branch: 'feature/catalogue-import', worktree: 'orchard-preview' },
    },
  },
  decorators: [
    (Story, { parameters }) => (
      <WorkbenchChromeProvider value={parameters.chrome}>
        <Story />
      </WorkbenchChromeProvider>
    ),
  ],
} satisfies Meta<typeof StatusBar>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Active: Story = {};
export const NoSessions: Story = {
  parameters: {
    chrome: { ...chrome, status: { ...chrome.status, liveCount: 0, showCommandHint: false } },
  },
};
export const Updating: Story = {
  parameters: {
    chrome: {
      ...chrome,
      update: {
        ...chrome.update,
        status: { type: 'updateStatus', status: 'downloading', percent: 42, version: '1.4.0' },
      },
    },
  },
};
export const WaitingForReview: Story = {
  parameters: {
    chrome: {
      ...chrome,
      status: {
        ...chrome.status,
        attentionCount: 1,
        waitingUntil: '2026-01-15T10:04:30Z',
        firstAttention: {
          key: shellSession.id,
          kind: 'session',
          sessionId: shellSession.id,
          threadId: null,
          reason: null,
          handle: null,
          detail: 'Confirm the import preview before publishing.',
        },
      },
    },
  },
};
export const LongBranchName: Story = {
  parameters: {
    chrome: { ...chrome, status: { ...chrome.status, branch: LONG_TEXT.split(' ')[0] } },
  },
};

export const UpdateReady: Story = {
  parameters: {
    chrome: {
      ...chrome,
      update: {
        ...chrome.update,
        status: {
          type: 'updateStatus',
          status: 'ready',
          version: '1.4.0',
          releaseNotes: 'Publish the orchard catalogue.',
        },
      },
    },
  },
  play: async ({ canvas }) =>
    expect(canvas.getByRole('button', { name: 'Update ready' })).toBeVisible(),
};
