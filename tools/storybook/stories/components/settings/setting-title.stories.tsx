import type { Meta, StoryObj } from '@storybook/react-vite';
import { SettingLabel, SettingTitle } from '../../../../../packages/client/settings/rows';

const meta = {
  title: 'Components/Settings/Setting title',
  component: SettingTitle,
  args: { title: 'Monospace font' },
} satisfies Meta<typeof SettingTitle>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const SearchMatch: Story = {
  render: (args) => (
    <SettingLabel.Provider
      value={(title) => (
        <>
          <mark>{title.slice(0, 2)}</mark>
          {title.slice(2)}
        </>
      )}
    >
      <SettingTitle {...args} />
    </SettingLabel.Provider>
  ),
};
