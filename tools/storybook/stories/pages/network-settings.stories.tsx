import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn, within } from 'storybook/test';
import { createFakeNetwork, PEOPLE } from '../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  HOME,
  peopleDirectory,
} from '../../../../packages/client/dashboard/people/people.fake';
import { SettingsPage } from '../../../../packages/client/settings/settings-page';
import { NetworkSettings } from '../../../../packages/client/sharing/network-settings';
import { useWindowSize } from '../../../../packages/client/shell/window-size';
import { demoAgents } from '../../fixtures/base';
import { NetworkStage } from '../../fixtures/dashboard';

const offer = { network: HOME, name: 'Alex’s network', from: PEOPLE.alex, to: PEOPLE.sam, at: 0 };
/** What the Cloud answers from now on. A story can have another window offer the network meanwhile. */
const waiting: { current: readonly object[] } = { current: [] };
function Stage({ me = PEOPLE.alex }: { me?: string }) {
  // One network for the story's life: a new one would start every dialog over.
  const [network] = useState(() => {
    const people = createPeopleCloud().cloud;
    return createFakeNetwork({
      directory: { ...peopleDirectory, me },
      cloud: (route, request) =>
        route === 'GET hand-overs' ? { ok: true, value: waiting.current } : people(route, request),
    });
  });
  const phone = useWindowSize() === 'phone';
  return (
    <NetworkStage network={network}>
      <SettingsPage
        agents={demoAgents}
        initialTab="network"
        phone={phone}
        onClose={fn()}
        onSetChangesView={fn()}
        signOut={fn()}
      />
    </NetworkStage>
  );
}

const meta = {
  title: 'Pages/Network settings',
  component: NetworkSettings,
  parameters: { layout: 'fullscreen' },
  render: (_args, { parameters }) => <Stage me={parameters.me} />,
} satisfies Meta<typeof NetworkSettings>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
export const Owner: Story = {
  play: async () => void (await body().findByRole('button', { name: 'Delete network…' })),
};
export const Member: Story = {
  parameters: { me: PEOPLE.sam },
  play: async () => void (await body().findByRole('button', { name: 'Leave network…' })),
};
export const HandOver: Story = {
  play: async ({ userEvent }) => {
    await userEvent.click(await body().findByRole('button', { name: 'Hand over…' }));
    await userEvent.type(await body().findByRole('combobox', { name: 'People' }), 'sam');
    await userEvent.click(await body().findByRole('option', { name: 'Sam' }));
  },
};
export const Delete: Story = {
  play: async ({ userEvent }) => {
    await userEvent.click(await body().findByRole('button', { name: 'Delete network…' }));
    await body().findByRole('dialog');
  },
};
export const ReplaceHandOver: Story = {
  beforeEach: () => () => {
    waiting.current = [];
  },
  play: async ({ userEvent }) => {
    await userEvent.click(await body().findByRole('button', { name: 'Hand over…' }));
    await userEvent.type(await body().findByRole('combobox', { name: 'People' }), 'pri');
    await userEvent.click(await body().findByRole('option', { name: 'Priya' }));
    waiting.current = [offer];
    await userEvent.click(await body().findByRole('button', { name: 'Hand over' }));
    await body().findByText('This takes back the hand-over to Sam.');
  },
};
