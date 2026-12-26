import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { AgentSetupGroup } from '../../../../../packages/client/agent-setup/agent-setup-group';
import type { SetupPlan } from '../../../../../packages/workspace/conduit-mcp/setup-types';
import { agentSetupStatus } from '../../../fixtures/agents';

const meta = {
  title: 'Components/Agents/AgentSetupGroup',
  component: AgentSetupGroup,
  parameters: { layout: 'centered' },

  args: {
    setup: { status: agentSetupStatus, checking: false, failed: false, refresh: fn() },
    connected: true,
    spendFocus: fn(),
  },
} satisfies Meta<typeof AgentSetupGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Installed: Story = {};
export const Loading: Story = {
  args: { setup: { ...meta.args.setup, status: null, checking: true } },
};
export const Failed: Story = {
  args: { setup: { ...meta.args.setup, status: null, failed: true } },
};
export const Offline: Story = {
  args: { connected: false, setup: { ...meta.args.setup, status: null } },
};

export const ReviewSetup: Story = {
  parameters: {
    host: {
      bridge: {
        mcpSetup: {
          async status() {
            return agentSetupStatus;
          },
          async plan(): Promise<SetupPlan> {
            return {
              id: 'repair-codex-hook',
              home: agentSetupStatus.home,
              permissions: [],
              entries: [
                {
                  cli: 'codex',
                  item: 'hook',
                  action: 'add',
                  path: agentSetupStatus.clis[0].items.hook.path,
                },
              ],
            };
          },
        },
      },
    },
  },
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Set up all' }));
    const preview = within(canvasElement.ownerDocument.body);
    const dialog = await preview.findByRole('dialog', { name: 'Review agent setup' });
    await waitFor(() =>
      expect(within(dialog).getByText(/^~\/\.codex\/hooks\.json$/)).toBeVisible(),
    );
  },
};
