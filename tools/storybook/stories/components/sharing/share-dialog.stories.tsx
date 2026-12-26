import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, within } from 'storybook/test';
import {
  createFakeNetwork,
  demoCloud,
  MACHINES,
  PEOPLE,
  SPACES,
} from '../../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  HOME,
  peopleDirectory,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { ConfirmControl } from '../../../../../packages/client/sharing/confirm-control';
import { FormDialog } from '../../../../../packages/client/sharing/form-dialog';
import { LevelField } from '../../../../../packages/client/sharing/level-field';
import { PeopleField } from '../../../../../packages/client/sharing/people-field';
import { LevelIcon, ResourceGlyph } from '../../../../../packages/client/sharing/resource-glyph';
import { ShareDialog } from '../../../../../packages/client/sharing/share-dialog';
import { NetworkStage } from '../../../fixtures/dashboard';

const laptop = { kind: 'machine', id: MACHINES.laptop };
const checkout = { kind: 'session', machine: MACHINES.laptop, session: 'checkout' };
const given = (to: string, on: object, level: string) => ({
  id: to,
  network: HOME,
  to,
  by: PEOPLE.alex,
  on,
  level,
  agentsToo: true,
  at: 0,
});
const OTHER = '00000000-0000-4000-8000-000000000099';
const COLLECTIONS = [{ spaces: [SPACES.infra], paths: ['skills/code-review'] }];
const network = (grants?: readonly object[]) => {
  const people = createPeopleCloud(grants && { 'GET grants': grants }).cloud;
  return createFakeNetwork({
    directory: peopleDirectory,
    cloud: async (route, request) => {
      if (route === 'GET collections') return { ok: true, value: COLLECTIONS };
      if (route === 'GET grants') return people(route, request);
      const library = await demoCloud(route, request);
      return library.ok ? library : people(route, request);
    },
  });
};
const meta = {
  title: 'Components/Sharing/ShareDialog',
  component: ShareDialog,
  subcomponents: {
    ConfirmControl,
    FormDialog,
    LevelField,
    PeopleField,
    LevelIcon,
    ResourceGlyph,
  },
  parameters: { layout: 'fullscreen' },
  args: {
    on: { kind: 'session', machine: MACHINES.laptop, session: 'checkout' },
    to: PEOPLE.sam,
    folder: '~/work/shop',
    onClose: fn(),
  },
  decorators: [
    (Story, { parameters }) => (
      <NetworkStage network={network(parameters.grants)}>
        <Story />
      </NetworkStage>
    ),
  ],
} satisfies Meta<typeof ShareDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const ready = async () => {
  await body().findByRole('button', { name: 'Share' });
  await body().findByText('You');
};
export const Session: Story = {
  play: async ({ userEvent }) => {
    await ready();
    await userEvent.click(await body().findByRole('radio', { name: 'Control' }));
  },
};
export const GiveControl: Story = {
  play: async ({ userEvent }) => {
    await ready();
    await userEvent.click(await body().findByRole('radio', { name: 'Control' }));
    await userEvent.click(await body().findByRole('button', { name: 'Share' }));
    await body().findByRole('alertdialog');
  },
};
export const RoleTooLow: Story = {
  args: { to: PEOPLE.jo },
  play: async () => void (await body().findByText('Priya is a Reviewer, who can only view.')),
};
export const Space: Story = {
  args: { on: { kind: 'space', id: SPACES.infra }, to: PEOPLE.jo, folder: undefined },
  play: async () => void (await body().findByText('code-review')),
};
export const Machine: Story = {
  args: { on: { kind: 'machine', id: MACHINES.workstation }, folder: undefined },
};
export const FindingPeople: Story = {
  args: { to: undefined },
  play: async ({ userEvent }) => {
    await userEvent.type(await body().findByRole('combobox'), 'a');
    await body().findByRole('option', { name: 'Sam' });
  },
};
/** Starts from what Sam has. Alex gave Priya the whole machine. */
export const SharedAlready: Story = {
  parameters: {
    grants: [given(PEOPLE.sam, checkout, 'control'), given(PEOPLE.jo, laptop, 'view')],
  },
  play: async () => void (await body().findByRole('img', { name: 'Through Laptop' })),
};
/** Sam can control it through one network; through another, Sam and the agents can view it. */
export const AgentsCanLess: Story = {
  parameters: {
    grants: [
      { ...given(PEOPLE.sam, checkout, 'control'), id: 'control', agentsToo: false },
      { ...given(PEOPLE.sam, checkout, 'view'), id: 'view', network: OTHER },
    ],
  },
  play: async () => {
    await ready();
    await body().findAllByRole('img', { name: 'Sam’s agents: View' });
  },
};
