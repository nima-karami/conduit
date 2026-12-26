import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { createFakeNetwork, PEOPLE } from '../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  HOME,
  peopleDirectory,
} from '../../../../packages/client/dashboard/people/people.fake';
import { JoinNetwork } from '../../../../packages/client/sharing/invite-page';
import { NetworkStage } from '../../fixtures/dashboard';

const [laptop, server] = peopleDirectory.machines;
const joined = {
  ...peopleDirectory,
  me: PEOPLE.sam,
  machines: [
    { ...laptop, owner: PEOPLE.sam, name: 'Sam’s laptop' },
    { ...server, owner: PEOPLE.sam, name: 'Sam’s server' },
  ],
};
const answers = {
  'GET invites/:token': {
    network: 'Alex’s network',
    by: { name: 'Alex' },
    role: 'Member',
    shares: [{ name: 'Docs site', kind: 'session', level: 'view' }],
    expiresAt: Date.now() + 1e8,
  },
  'GET directory': joined,
  'POST invites/:token/answer': { network: HOME, waiting: false },
};
const meta = {
  title: 'Pages/Invite',
  component: JoinNetwork,
  parameters: { layout: 'fullscreen' },
  args: { token: 'token', open: fn() },
  render: (args, { parameters }) => {
    const cloud = createPeopleCloud({ ...answers, ...parameters.answers });
    if (parameters.over) cloud.refusals.set('GET invites/:token', { ok: false, error: 'expired' });
    const signedIn = parameters.signedIn === true;
    return (
      <NetworkStage
        network={createFakeNetwork({
          directory: signedIn ? { ...joined, networks: [] } : null,
          status: signedIn ? 'online' : 'signed-out',
          cloud: cloud.cloud,
        })}
      >
        <JoinNetwork {...args} />
      </NetworkStage>
    );
  },
} satisfies Meta<typeof JoinNetwork>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignedOut: Story = {
  play: async ({ canvas }) => void (await canvas.findByText('Docs site')),
};
export const Ready: Story = {
  parameters: { signedIn: true },
  play: async ({ canvas }) => void (await canvas.findByRole('button', { name: 'Join' })),
};
export const Expired: Story = {
  parameters: { over: true },
  play: async ({ canvas }) => void (await canvas.findByRole('heading')),
};
export const BringMachines: Story = {
  parameters: { signedIn: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Join' }));
    await canvas.findByText('Bring your machines?');
  },
};
export const WaitingForInviter: Story = {
  parameters: {
    signedIn: true,
    answers: { 'POST invites/:token/answer': { network: null, waiting: true } },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Join' }));
    await canvas.findByText('Waiting for Alex');
  },
};
