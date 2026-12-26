import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { createFakeNetwork } from '../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  peopleDirectory,
} from '../../../../packages/client/dashboard/people/people.fake';
import { LinksReplacedNotice } from '../../../../packages/client/pages/links-replaced-notice';
import { NetworkStage } from '../../fixtures/dashboard';

const notice: LinksReplaced = {
  machines: [{ id: 'w', name: 'Workstation', system: 'linux' }],
  people: [{ id: 'person-sam', name: 'Sam' }],
  undelivered: [],
  rules: [],
  unreadable: [],
};
const answer = async () => ({ ok: true, value: notice }) as const;

/** What the app mounts: it opens by itself, once for each person on this machine. */
const meta = {
  title: 'Pages/Links replaced/Notice',
  component: LinksReplacedNotice,
  parameters: { layout: 'fullscreen' },
  args: {
    calls: { get: answer, dismiss: answer },
    signIn: fn(),
    permissionUpgradeReady: true,
  },
  beforeEach: () => localStorage.removeItem('conduit.links-replaced.seen'),
  render: (args) => (
    <NetworkStage
      network={createFakeNetwork({
        directory: peopleDirectory,
        cloud: createPeopleCloud({}).cloud,
      })}
    >
      <LinksReplacedNotice {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof LinksReplacedNotice>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InvitesOverIt: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Invite Sam' }));
    await expect(await screen.findAllByRole('dialog')).toHaveLength(2);
  },
};
