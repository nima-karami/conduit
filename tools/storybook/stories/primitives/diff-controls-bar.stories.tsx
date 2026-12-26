import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn } from 'storybook/test';
import { DiffControlsBar } from '../../../../packages/client/source-control/diff-controls-bar';

const meta = {
  title: 'Primitives/DiffControlsBar',
  component: DiffControlsBar,
  parameters: { layout: 'centered' },
  render: function DiffExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <DiffControlsBar
        {...args}
        onToggleSideBySide={() => {
          updateArgs({ sideBySide: !args.sideBySide });
          args.onToggleSideBySide?.();
        }}
      />
    );
  },
  args: {
    sideBySide: false,
    hasChanges: true,
    onToggleSideBySide: fn(),
    onPrevChange: fn(),
    onNextChange: fn(),
  },
} satisfies Meta<typeof DiffControlsBar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Inline: Story = {};
export const SideBySide: Story = { args: { sideBySide: true } };
export const NoChanges: Story = { args: { hasChanges: false } };
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('button', { name: 'Next change' }).focus();
  },
};
