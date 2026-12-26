import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { IconPickerModal } from '../../../../../packages/client/settings/icon-picker-modal';

const meta = {
  title: 'Components/Agents/IconPickerModal',
  component: IconPickerModal,
  parameters: { layout: 'fullscreen' },

  args: { currentIcon: undefined, onSelect: fn(), onClear: fn(), onClose: fn() },
} satisfies Meta<typeof IconPickerModal>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Automatic: Story = {};
export const CustomIcon: Story = { args: { currentIcon: 'compass' } };
export const NoMatches: Story = {
  play: async ({ canvasElement }) => {
    const ui = within(canvasElement.ownerDocument.body);
    await userEvent.type(
      await ui.findByRole('textbox', { name: 'Search icons' }),
      'orchard-compass-not-a-glyph',
    );
    await ui.findByText(/No icons match/);
  },
};
