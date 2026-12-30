import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PinNote } from '../../../../../packages/client/settings/rows';

const meta = {
  title: 'Components/Settings/Pin note',
  component: PinNote,
  args: { pinned: true, onFollow: fn() },
} satisfies Meta<typeof PinNote>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
