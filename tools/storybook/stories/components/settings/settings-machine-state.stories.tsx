import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SettingsMachineState } from '../../../../../packages/client/settings/settings-machine-state';
import {
  SettingsTargetProvider,
  useSettingsTarget,
} from '../../../../../packages/client/settings/settings-target';
import type { ConfigReply } from '../../../../../packages/workspace/contracts/machine-config';
import { LONG_TEXT } from '../../../fixtures/base';
import { useMachineConfig, withStore } from '../../../fixtures/network-store';
import { linkedMachines, settingsStore, workshop } from '../../../fixtures/settings-machines';

function StateFromTarget() {
  return <SettingsMachineState target={useSettingsTarget()} onOpenMachine={fn()} />;
}

const meta = {
  title: 'Components/Settings/Machine state',
  component: SettingsMachineState,
  decorators: [withStore(settingsStore)],
} satisfies Meta<typeof SettingsMachineState>;
export default meta;

type Story = StoryObj;

function stateStory(machine: (typeof linkedMachines)[number], reply?: ConfigReply): Story {
  return {
    beforeEach: useMachineConfig(reply),
    render: () => (
      <SettingsTargetProvider machineId={machine.machineId}>
        <StateFromTarget />
      </SettingsTargetProvider>
    ),
  };
}
const failed = (error: 'no_answer' | 'unavailable' | 'peer_incompatible', message: string) =>
  ({ ok: false, error, message }) as const;

export const Loading = stateStory(workshop);
export const Disconnected = stateStory(linkedMachines[1]);
export const OlderPeer: Story = {
  ...stateStory(linkedMachines[2], failed('peer_incompatible', 'Older')),
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Open Orchard archive' })).toBeVisible(),
};
export const ReadFailure: Story = {
  ...stateStory(workshop, failed('no_answer', LONG_TEXT)),
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Try again' })).toBeVisible(),
};
export const ReadOnly: Story = {
  ...stateStory(
    workshop,
    failed('unavailable', 'Settings are unavailable while the machine is restarting.'),
  ),
  play: async ({ canvas }) =>
    expect(
      await canvas.findByText('Settings are unavailable while the machine is restarting.'),
    ).toBeVisible(),
};
/** Gone from the directory, or somebody else's now, while its page was open. */
export const Gone: Story = {
  ...stateStory({ ...workshop, machineId: 'gone' }),
  play: async ({ canvas }) =>
    expect(await canvas.findByText('This machine isn’t available any more.')).toBeVisible(),
};
