import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor } from 'storybook/test';
import {
  createFakeNetwork,
  MACHINES,
  PEOPLE,
} from '../../../../../packages/client/dashboard/network.fake';
import {
  demoRoles,
  peopleDirectory,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { TerminalViewAccess } from '../../../../../packages/client/terminal/terminal-view-access';
import { qualify } from '../../../../../packages/workspace/contracts/machine-id';
import { withStore } from '../../../fixtures/network-store';

const machine = MACHINES.laptop;
const session = 'checkout';
const sessionId = qualify(machine, session);
const viewing = (me: string) =>
  createFakeNetwork({
    cloud: async (route) =>
      route === 'GET networks/:id/roles'
        ? { ok: true, value: demoRoles }
        : { ok: false, error: 'not_found' },
    directory: {
      ...peopleDirectory,
      me,
      sessions: peopleDirectory.sessions.map((entry) =>
        entry.machine === machine && entry.session === session
          ? { ...entry, access: 'view' }
          : entry,
      ),
    },
  }).store;

const meta = {
  title: 'Components/Agents/TerminalViewAccess',
  component: TerminalViewAccess,
  parameters: { layout: 'centered' },
  args: { sessionId },
} satisfies Meta<typeof TerminalViewAccess>;
export default meta;

type Story = StoryObj<typeof meta>;

export const CanAskForControl: Story = {
  decorators: [withStore(viewing(PEOPLE.sam))],
  play: async ({ canvas }) => {
    const eye = canvas.getByRole('button', { name: 'View only' });
    await waitFor(() => expect(eye).toHaveAttribute('aria-expanded', 'false'));
    await userEvent.click(eye);
    await expect(canvas.getByRole('button', { name: 'Ask for Control' })).toBeVisible();
  },
};

export const ViewOnlyRole: Story = {
  decorators: [withStore(viewing(PEOPLE.jo))],
  play: async ({ canvas }) => {
    const eye = canvas.getByRole('button', { name: 'View only' });
    await waitFor(() =>
      expect(eye).toHaveAttribute('title', 'View only. Your role allows viewing only.'),
    );
    await expect(eye).toHaveAttribute('aria-disabled', 'true');
  },
};
