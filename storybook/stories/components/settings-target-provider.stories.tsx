import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { SettingsMachineState } from '../../../webview/components/settings-machine-state';
import { Toggle } from '../../../webview/components/toggle';
import {
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../../../webview/settings-target';
import {
  linkedMachines,
  settingsMachineHost,
  workshop,
  workshopSnapshot,
} from '../../fixtures/settings-machines';

function TrackFolderSetting() {
  const target = useSettingsTarget();
  const { hasValues } = useSettingsTargetDetail();
  return (
    <>
      <SettingsMachineState
        target={target}
        hasValues={hasValues}
        onConnect={fn()}
        onUpdate={fn()}
      />
      {hasValues && (
        <Toggle
          ariaLabel="Track working directory"
          value={target.values.trackCwd}
          onChange={(value) => target.set('trackCwd', value)}
          disabled={target.state.kind !== 'ready'}
        />
      )}
    </>
  );
}

const meta = {
  title: 'Components/Settings/Target provider',
  component: SettingsTargetProvider,
  args: { machineId: null, children: <TrackFolderSetting /> },
} satisfies Meta<typeof SettingsTargetProvider>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Local: Story = {};
export const Remote: Story = {
  args: { machineId: workshop.machineId },
  parameters: {
    host: settingsMachineHost(workshop, {
      ok: true,
      result: { ...workshopSnapshot, values: { ...workshopSnapshot.values, trackCwd: false } },
    }),
  },
  play: async ({ canvas }) => {
    const toggle = await canvas.findByRole('switch', { name: 'Track working directory' });
    await waitFor(() => expect(toggle).not.toBeChecked());
  },
};
export const Loading: Story = {
  args: { machineId: 'workshop-loading' },
  parameters: { host: settingsMachineHost({ ...workshop, machineId: 'workshop-loading' }) },
  play: async ({ canvas }) =>
    expect(await canvas.findByText(/Loading settings from/)).toBeVisible(),
};
export const Offline: Story = {
  args: { machineId: linkedMachines[1].machineId },
  parameters: { host: settingsMachineHost(linkedMachines[1]) },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Reconnect' })).toBeVisible(),
};
export const Incompatible: Story = {
  args: { machineId: linkedMachines[2].machineId },
  parameters: { host: settingsMachineHost(linkedMachines[2]) },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Update' })).toBeVisible(),
};
