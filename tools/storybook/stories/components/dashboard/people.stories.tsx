import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { createFakeNetwork, PEOPLE } from '../../../../../packages/client/dashboard/network.fake';
import { ActivityPage } from '../../../../../packages/client/dashboard/people/activity';
import { Everyone } from '../../../../../packages/client/dashboard/people/everyone';
import {
  createPeopleCloud,
  HOME,
  peopleDirectory,
  ROLES,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { PersonPage } from '../../../../../packages/client/dashboard/people/person-page';
import { RoleDialog } from '../../../../../packages/client/dashboard/people/role-dialog';
import { RolesPage } from '../../../../../packages/client/dashboard/people/roles';
import type { DashboardPlace } from '../../../../../packages/client/shell/navigation';
import { DashboardStage } from '../../../fixtures/dashboard';
import { atWindowSize } from '../../../fixtures/viewport';

type Page = Extract<DashboardPlace, { section: 'people' }>['page'];
const stage =
  (page?: Page, answers?: Record<string, unknown>, directory = peopleDirectory) =>
  () => (
    <DashboardStage
      network={createFakeNetwork({ directory, cloud: createPeopleCloud(answers).cloud })}
      at={{ view: 'dashboard', section: 'people', page }}
    />
  );

const meta = {
  title: 'Components/Dashboard/People',
  component: Everyone,
  subcomponents: { PersonPage, RolesPage, RoleDialog, ActivityPage },
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const suspended = (person: string, personName: string) => ({
  network: HOME,
  name: 'Alex’s network',
  owner: PEOPLE.alex,
  ownerName: 'Alex',
  person,
  personName,
  role: ROLES.member,
});
export const Everybody: Story = { render: stage() };
/** A phone lists the invites under the people; wider windows have a table. */
export const EverybodyPhone: Story = {
  render: stage(),
  beforeEach: atWindowSize('phone'),
  play: async ({ canvas }) =>
    void (await canvas.findByRole('button', { name: 'Cancel the invite for lee@example.com' })),
};
export const TabsNarrow: Story = { render: stage('roles'), beforeEach: atWindowSize('narrow') };
export const TabsPhone: Story = {
  render: stage('activity'),
  beforeEach: atWindowSize('phone'),
  play: async ({ canvas }) =>
    void (await expect(await canvas.findByRole('tab', { name: 'Activity' })).toHaveAttribute(
      'aria-selected',
      'true',
    )),
};
export const Person: Story = {
  render: stage({ person: PEOPLE.sam }),
  play: async ({ canvas }) => void (await canvas.findByText('Search index')),
};
export const OnlyMe: Story = {
  render: stage(
    undefined,
    { 'GET networks/:id/invites': [] },
    {
      ...peopleDirectory,
      people: peopleDirectory.people.slice(0, 1),
    },
  ),
};
export const Suspended: Story = {
  render: stage(undefined, {
    'GET memberships/suspended': [suspended('kim', 'Kim'), suspended('noor', 'Noor')],
  }),
  play: async ({ canvas }) => void (await canvas.findByRole('button', { name: 'Confirm' })),
};
export const WaitingForOwner: Story = {
  render: stage(undefined, {
    'GET memberships/suspended': [
      {
        ...suspended(PEOPLE.alex, 'Alex'),
        network: 'kims',
        name: 'Kim’s network',
        ownerName: 'Kim',
      },
    ],
  }),
  play: async ({ canvas }) => void (await canvas.findByText('Waiting for Kim')),
};
/** A Guest may not see the owner who offers it. */
export const Offered: Story = {
  render: stage(
    undefined,
    {
      'GET hand-overs': [
        { network: HOME, name: 'Alex’s network', from: 'hidden', to: PEOPLE.sam, at: 0 },
      ],
    },
    { ...peopleDirectory, me: PEOPLE.sam },
  ),
  play: async ({ canvas }) => void (await canvas.findByRole('button', { name: 'Accept' })),
};
export const Remove: Story = {
  render: stage({ person: PEOPLE.sam }),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'More for Sam' }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('menuitem', { name: 'Remove…' }));
    await body.findByRole('alertdialog');
  },
};
export const LowerRole: Story = {
  render: stage(),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Sam’s role' }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('menuitem', { name: 'Reviewer' }));
    await body.findByRole('alertdialog');
  },
};
export const RowMenu: Story = {
  render: stage(),
  play: async ({ canvas, userEvent }) =>
    void (await userEvent.click(await canvas.findByRole('button', { name: 'More for Sam' }))),
};
export const RoleMenu: Story = {
  render: stage(),
  play: async ({ canvas, userEvent }) =>
    void (await userEvent.click(await canvas.findByRole('button', { name: 'Sam’s role' }))),
};
export const RoleRowMenu: Story = {
  render: stage('roles'),
  play: async ({ canvas, userEvent }) =>
    void (await userEvent.click(await canvas.findByRole('button', { name: 'More for Reviewer' }))),
};
export const Roles: Story = {
  render: stage('roles'),
  play: async ({ canvas }) => void (await canvas.findByText('Reviewer')),
};
export const NewRole: Story = {
  render: stage('roles'),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByText('Reviewer');
    await userEvent.click(await canvas.findByRole('button', { name: 'New role' }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.type(await body.findByRole('textbox', { name: 'Name' }), 'Reviewer');
    await userEvent.click(body.getByRole('checkbox', { name: 'Suggest Library changes' }));
  },
};
export const Activity: Story = {
  render: stage('activity'),
  play: async ({ canvas }) =>
    void (await canvas.findByText('joined as Reviewer', { exact: false })),
};
export const NoActivity: Story = {
  render: stage('activity', { 'GET networks/:id/activity': [] }),
  play: async ({ canvas }) => void (await canvas.findByText('Nothing yet')),
};
export const Inviting: Story = {
  render: stage(),
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Invite' }));
    const page = within(canvasElement.ownerDocument.body);
    await waitFor(() => expect(page.getByRole('dialog', { name: 'Invite' })).toBeVisible());
  },
};
export const ActivityUnreachable: Story = {
  render: () => {
    const { cloud, refusals } = createPeopleCloud();
    refusals.set('GET networks/:id/activity', { ok: false, error: 'cloud_unreachable' });
    return (
      <DashboardStage
        network={createFakeNetwork({ directory: peopleDirectory, cloud })}
        at={{ view: 'dashboard', section: 'people', page: 'activity' }}
      />
    );
  },
  play: async ({ canvas }) => {
    const alert = await canvas.findByRole('alert');
    await expect(within(alert).getByRole('button')).toBeVisible();
  },
};
