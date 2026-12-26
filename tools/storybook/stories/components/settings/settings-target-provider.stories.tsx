import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { Toggle } from '../../../../../packages/client/components/toggle';
import { SettingsMachineState } from '../../../../../packages/client/settings/settings-machine-state';
import {
  SettingsTargetProvider,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../../../../../packages/client/settings/settings-target';
import { useMachineConfig, withStore } from '../../../fixtures/network-store';
import { settingsStore, workshop, workshopSnapshot } from '../../../fixtures/settings-machines';

function TrackFolderSetting() {
  const target = useSettingsTarget();
  const { hasValues } = useSettingsTargetDetail();
  return (
    <>
      <SettingsMachineState target={target} onOpenMachine={fn()} />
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
  decorators: [withStore(settingsStore)],
  args: { machineId: null, children: <TrackFolderSetting /> },
} satisfies Meta<typeof SettingsTargetProvider>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Local: Story = {};
export const Remote: Story = {
  args: { machineId: workshop.machineId },
  beforeEach: useMachineConfig({
    ok: true,
    result: { ...workshopSnapshot, values: { ...workshopSnapshot.values, trackCwd: false } },
  }),
  play: async ({ canvas }) => {
    const toggle = await canvas.findByRole('switch', { name: 'Track working directory' });
    await waitFor(() => expect(toggle).not.toBeChecked());
  },
};
