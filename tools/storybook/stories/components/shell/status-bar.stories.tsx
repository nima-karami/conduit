import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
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
export const Away: Story = {
  parameters: {
    chrome: {
      ...chrome,
      presence: {
        state: 'away',
        since: '2026-01-15T09:55:00Z',
        until: '2026-01-15T11:30:00Z',
        lastAway: null,
      },
    },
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

const here = {
  state: 'here' as const,
  since: '2026-01-15T09:55:00Z',
  until: null,
  lastAway: null,
};
export const Present: Story = {
  parameters: { chrome: { ...chrome, presence: here } },
  play: async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: 'Away' });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).not.toHaveClass('statusbar__away--on');
  },
};
export const AwayIndefinitely: Story = {
  parameters: { chrome: { ...chrome, presence: { ...here, state: 'away' } } },
  play: async ({ canvas }) =>
    expect(canvas.getByRole('button', { name: 'Away' })).toHaveClass('statusbar__away--on'),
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
export const AwayMenuOpen: Story = {
  parameters: Present.parameters,
  play: async ({ canvasElement }) => {
    const button = canvasElement.querySelector<HTMLButtonElement>('[data-status-item="away"]');
    if (!button) throw new Error('Away button is missing');
    await userEvent.click(button);
    await expect(button).toHaveAttribute('aria-expanded', 'true');
  },
};
