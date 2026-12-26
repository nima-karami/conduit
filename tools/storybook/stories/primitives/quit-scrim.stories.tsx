import type { Meta, StoryObj } from '@storybook/react-vite';

import { QuitScrim } from '../../../../packages/client/shell/quit-scrim';

const meta = {
  title: 'Primitives/QuitScrim',
  component: QuitScrim,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof QuitScrim>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Closing: Story = {};
