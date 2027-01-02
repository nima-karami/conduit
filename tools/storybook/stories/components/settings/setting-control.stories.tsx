import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Toggle } from '../../../../../packages/client/components/toggle';
import { SettingControl } from '../../../../../packages/client/settings/setting-groups';

const meta = {
  title: 'Components/Settings/Setting control',
  component: SettingControl,
  args: {
    row: {
      name: 'Minimap',
      control: <Toggle value={true} onChange={fn()} />,
    },
  },
} satisfies Meta<typeof SettingControl>;
export default meta;

export const ToggleRow: StoryObj<typeof meta> = {};
