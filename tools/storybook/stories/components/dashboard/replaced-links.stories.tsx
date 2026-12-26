import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, userEvent, waitFor } from 'storybook/test';
import { ReplacedLinks } from '../../../../../packages/client/dashboard/machines/replaced-links';
import '../../../../../packages/client/dashboard/machines/machines.css';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';
import type { StoryHostSpec } from '../../../host/story-host';

const notice: LinksReplaced = {
  machines: [
    { id: 'w', name: 'Workstation', system: 'linux' },
    { id: 'm', name: 'Mac', system: 'darwin' },
  ],
  people: [{ id: 'sam', name: 'Sam' }],
  undelivered: [],
  rules: [],
  unreadable: [],
};

/** Above the machines, on the computer that had the links. */
const meta = {
  title: 'Components/Dashboard/ReplacedLinks',
  component: ReplacedLinks,
  parameters: {
    layout: 'fullscreen',
    host: {
      bridge: {
        linksReplaced: {
          get: async () => ({ ok: true, value: notice }),
          dismiss: async (id) => ({
            ok: true,
            value: { ...notice, machines: notice.machines.filter((machine) => machine.id !== id) },
          }),
        },
      },
    } satisfies StoryHostSpec,
  },
  render: () => (
    <NetworkStage network={createFakeNetwork()}>
      <ReplacedLinks />
    </NetworkStage>
  ),
} satisfies Meta<typeof ReplacedLinks>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {
  play: async () => {
    await screen.findByRole('button', { name: 'Links are now your network' });
  },
};
export const Opened: Story = {
  play: async () => {
    await userEvent.click(
      await screen.findByRole('button', { name: 'Links are now your network' }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss Mac' }));
    await waitFor(() => expect(screen.queryByText('Mac')).toBeNull());
    await waitFor(() => expect(screen.getByText('Workstation')).toBeVisible(), { timeout: 15_000 });
  },
};
