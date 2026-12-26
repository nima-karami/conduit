import type { Meta, StoryObj } from '@storybook/react-vite';
import { BarOutline } from '../../../../../packages/client/shell/bar-menu';

const EDGE = '1px solid var(--border)';

/** What hangs from a bar, as it stands once it is open: one shape with the bar. */
const meta = {
  title: 'Components/Shell/BarOutline',
  component: BarOutline,
  render: (args) => {
    const up = args.side === 'up';
    const bar = (
      <div style={{ height: 57, border: EDGE, borderRadius: 14, background: 'var(--panel)' }} />
    );
    return (
      <div style={{ width: 420, padding: 24 }}>
        {!up && bar}
        <div
          className={`popover bar-hung bar-hung--${up ? 'up' : 'down'}`}
          style={{ position: 'relative', width: 220, height: 130, marginInlineStart: 188 }}
        >
          <BarOutline {...args} />
        </div>
        {up && bar}
      </div>
    );
  },
} satisfies Meta<typeof BarOutline>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Down: Story = { args: { side: 'down', end: 12 } };
export const Up: Story = { args: { side: 'up', end: 12 } };
