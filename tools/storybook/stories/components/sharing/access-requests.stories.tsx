import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import {
  createFakeNetwork,
  MACHINES,
  PEOPLE,
} from '../../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  peopleDirectory,
  ROLES,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { AccessRequestInbox } from '../../../../../packages/client/sharing/access-request-inbox';
import { TerminalViewAccess } from '../../../../../packages/client/terminal/terminal-view-access';
import { NetworkStage } from '../../../fixtures/dashboard';

const meta = {
  title: 'Components/Sharing/Access requests',
  component: AccessRequestInbox,
  subcomponents: { TerminalViewAccess },
  parameters: { layout: 'centered' },
} satisfies Meta<typeof AccessRequestInbox>;
export default meta;
type Story = StoryObj;

const resource = { kind: 'session', machine: MACHINES.laptop, session: 'checkout' } as const;
const viewer = (mayRequestControl: boolean) =>
  createFakeNetwork({
    cloud: createPeopleCloud().cloud,
    directory: {
      ...peopleDirectory,
      me: PEOPLE.sam,
      people: peopleDirectory.people.map((person) =>
        person.id === PEOPLE.sam && !mayRequestControl
          ? { ...person, roles: person.roles.map((role) => ({ ...role, role: ROLES.reviewer })) }
          : person,
      ),
      sessions: peopleDirectory.sessions.map((session) =>
        session.machine === resource.machine && session.session === resource.session
          ? { ...session, access: 'view' }
          : session,
      ),
    },
  });

const view = (mayRequestControl: boolean) => (
  <NetworkStage network={viewer(mayRequestControl)}>
    <div className="termpane-wrap" style={{ width: 380, height: 160 }}>
      <TerminalViewAccess sessionId={qualify(resource.machine, resource.session)} />
    </div>
  </NetworkStage>
);

export const ViewOnly: Story = {
  render: () => view(false),
};
export const RequestControl: Story = {
  render: () => view(true),
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement);
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'View only' })).toHaveAttribute(
        'aria-expanded',
        'false',
      ),
    );
    await userEvent.click(canvas.getByRole('button', { name: 'View only' }));
    await expect(canvas.getByRole('button', { name: 'Ask for Control' })).toBeVisible();
  },
};
export const Received: Story = {
  render: () => (
    <NetworkStage network={createFakeNetwork()}>
      <AccessRequestInbox
        requests={[{ id: PEOPLE.jo, from: PEOPLE.sam, on: resource, at: 1, level: 'control' }]}
      />
    </NetworkStage>
  ),
};
