import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Toggle } from '../../../../../packages/client/components/toggle';
import { SettingGroups } from '../../../../../packages/client/settings/setting-groups';

const meta = {
  title: 'Components/Settings/Setting groups',
  component: SettingGroups,
  args: {
    columns: [
      [
        {
          title: 'Sessions',
          rows: [
            { name: 'Switch to a new session', control: <Toggle value={true} onChange={fn()} /> },
          ],
        },
      ],
      [
        {
          title: 'Editor',
          rows: [{ name: 'Minimap', control: <Toggle value={false} onChange={fn()} /> }],
        },
      ],
    ],
  },
} satisfies Meta<typeof SettingGroups>;
export default meta;

export const TwoColumns: StoryObj<typeof meta> = {};
