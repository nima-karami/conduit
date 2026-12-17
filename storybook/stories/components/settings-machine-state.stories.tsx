import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SettingsMachineState } from '../../../webview/components/settings-machine-state';
import { SettingsTargetProvider, useSettingsTarget } from '../../../webview/settings-target';
import { LONG_TEXT } from '../../fixtures/base';
import { linkedMachines, settingsMachineHost, workshop } from '../../fixtures/settings-machines';

function StateFromTarget({
  hasValues,
  onConnect,
  onUpdate,
}: Omit<React.ComponentProps<typeof SettingsMachineState>, 'target'>) {
  return (
    <SettingsMachineState target={useSettingsTarget()} {...{ hasValues, onConnect, onUpdate }} />
  );
}

const meta = {
  title: 'Components/Settings/Machine state',
  component: SettingsMachineState,
} satisfies Meta<typeof SettingsMachineState>;
export default meta;

type Story = StoryObj<{ hasValues?: boolean }>;

function stateStory(machine: (typeof linkedMachines)[number], hasValues = false): Story {
  return {
    parameters: { host: settingsMachineHost(machine) },
    render: () => (
      <SettingsTargetProvider machineId={machine.machineId}>
        <StateFromTarget hasValues={hasValues} onConnect={fn()} onUpdate={fn()} />
      </SettingsTargetProvider>
    ),
  };
}

export const Loading = stateStory(workshop);
export const Disconnected = stateStory(linkedMachines[1]);
export const DisconnectedWithCachedValues = stateStory(linkedMachines[1], true);
export const OlderPeer = stateStory(linkedMachines[2]);
export const ReadFailure: Story = {
  ...stateStory(workshop),
  parameters: {
    host: settingsMachineHost(workshop, { ok: false, error: 'no_answer', message: LONG_TEXT }),
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Try again' })).toBeVisible(),
};
export const ReadOnly: Story = {
  ...stateStory(workshop),
  parameters: {
    host: settingsMachineHost(workshop, {
      ok: false,
      error: 'unavailable',
      message: 'Settings are unavailable while the machine is restarting.',
    }),
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByText('Settings are unavailable while the machine is restarting.'),
    ).toBeVisible(),
};
