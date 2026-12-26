import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, within } from 'storybook/test';
import { MenuButton } from '../../../../../packages/client/components/menu-button';
import { createFakeNetwork, MACHINES } from '../../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  HOME,
  peopleDirectory,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { AskForAccess } from '../../../../../packages/client/sharing/ask-access';
import { InviteDialog } from '../../../../../packages/client/sharing/invite-dialog';
import { NetworkStage } from '../../../fixtures/dashboard';

const made = {
  invite: { id: 'made' },
  url: 'https://conduit.example/invite/q3Zt0b8W',
  mailed: false,
};
const meta = {
  title: 'Components/Sharing/InviteDialog',
  component: InviteDialog,
  subcomponents: { AskForAccess, MenuButton },
  parameters: { layout: 'fullscreen' },
  args: { network: HOME, onClose: fn() },
  decorators: [
    (Story) => (
      <NetworkStage
        network={createFakeNetwork({
          directory: peopleDirectory,
          cloud: createPeopleCloud({ 'POST networks/:id/invites': made }).cloud,
        })}
      >
        <Story />
      </NetworkStage>
    ),
  ],
} satisfies Meta<typeof InviteDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
export const Filled: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await body().findByRole('textbox', { name: 'Email' }), 'lee@example.com');
    await userEvent.click(await body().findByRole('button', { name: 'Share something' }));
    await userEvent.click(await body().findByRole('menuitem', { name: 'Docs site' }));
  },
};
export const LinkReady: Story = {
  play: async ({ userEvent }) => {
    const copy = await body().findByRole('button', { name: 'Copy link' });
    await body().findByText('Guest');
    await userEvent.click(copy);
    await body().findByRole('textbox', { name: 'Link' });
  },
};
export const NotMailed: Story = {
  play: async ({ userEvent }) => {
    await userEvent.type(await body().findByRole('textbox', { name: 'Email' }), 'lee@example.com');
    await userEvent.click(await body().findByRole('button', { name: 'Send' }));
    await body().findByRole('textbox', { name: 'Link' });
  },
};
export const Asking: Story = {
  render: () => <AskForAccess on={{ kind: 'machine', id: MACHINES.build }} />,
};
