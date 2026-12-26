import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { CenterEmptyState } from '../../../../../packages/client/components/empty-state';
import { demoAgents, demoRepos, LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Shell/Center empty state',
  component: CenterEmptyState,
  parameters: { layout: 'fullscreen' },
  args: { repos: demoRepos, agents: demoAgents, onNewSession: fn() },
} satisfies Meta<typeof CenterEmptyState>;
export default meta;

type Story = StoryObj<typeof meta>;
export const WithHistory: Story = {};
export const FirstRun: Story = { args: { repos: [] } };
export const LongFolderName: Story = {
  args: { repos: demoRepos.map((repo) => ({ ...repo, name: LONG_TEXT })) },
};
export const WithoutNewSessionAction: Story = { args: { onNewSession: undefined } };

export const NoAvailableRoutes: Story = {
  args: { repos: [], agents: [], onNewSession: undefined },
};

export const PlainShellAvailable: Story = {
  args: {
    agents: [
      ...demoAgents,
      {
        ...demoAgents[0],
        id: 'shell:bash',
        label: 'Bash',
        command: 'bash',
        args: [],
        cwdStrategy: 'workspaceFolder',
      },
    ],
  },
};
