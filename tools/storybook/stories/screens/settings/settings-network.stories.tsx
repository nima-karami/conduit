import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { createFakeNetwork, PEOPLE } from '../../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  HOME,
  peopleDirectory,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { type ScreenSpec, type ScreenStep, screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings network',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

function scene(state: 'owner' | 'member' | 'offered' | 'failed') {
  const lighthouse = { ...peopleDirectory.networks[0], id: PEOPLE.jo, name: 'Lighthouse' };
  const offers =
    state === 'owner' || state === 'failed'
      ? []
      : [
          {
            network: state === 'offered' ? HOME : lighthouse.id,
            name: state === 'offered' ? 'Harbour' : lighthouse.name,
            from: PEOPLE.alex,
            to: PEOPLE.sam,
            at: 0,
          },
        ];
  const people = createPeopleCloud({ 'GET hand-overs': offers });
  if (state === 'failed')
    people.refusals.set('PATCH networks/:id', { ok: false, error: 'timeout' });
  const network = createFakeNetwork({
    directory: {
      ...peopleDirectory,
      me: state === 'member' ? PEOPLE.sam : PEOPLE.alex,
      networks: [{ ...peopleDirectory.networks[0], name: 'Harbour' }, lighthouse],
    },
    cloud: people.cloud,
  });
  return {
    spec: {
      host: settingsHost(),
      open: [
        openSettings('Network'),
        async (page) => {
          if (state !== 'member') return;
          const ui = within(page);
          const form = within(await ui.findByRole('region', { name: /^Network$/ }));
          await userEvent.click(await form.findByRole('button', { name: /^Network$/ }));
          await userEvent.click(await ui.findByRole('menuitem', { name: 'Lighthouse' }));
        },
      ],
      settled:
        state === 'owner' || state === 'failed'
          ? '.network-settings__columns'
          : state === 'offered'
            ? '.network-settings .item-row__detail'
            : '.network-settings [data-setting="Ownership offered to you"]',
    } satisfies ScreenSpec,
    args: { network: network.store },
  };
}

const owner = scene('owner');
const member = scene('member');
const offered = scene('offered');

export const Owner = { ...screenStory('settings-network/owner', owner.spec), args: owner.args };
export const Member = { ...screenStory('settings-network/member', member.spec), args: member.args };
export const Offered = {
  ...screenStory('settings-network/offered', offered.spec),
  args: offered.args,
};

const failed = scene('failed');

const editName =
  (save: boolean): ScreenStep =>
  async (page) => {
    const ui = within(page);
    const field = await ui.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(field);
    await userEvent.type(field, save ? 'Pier{Enter}' : 'Pier');
    if (save) await ui.findByText('Could not save the network name.');
  };

export const EditingName = {
  ...screenStory('settings-network/editing-name', {
    ...owner.spec,
    open: [...owner.spec.open, editName(false)],
    settled: 'input[aria-label="Name"]:focus',
  }),
  args: owner.args,
};

export const RenameFailed = {
  ...screenStory('settings-network/rename-failed', {
    ...failed.spec,
    open: [...failed.spec.open, editName(true)],
    settled: 'input[aria-label="Name"]:focus',
  }),
  args: failed.args,
};
