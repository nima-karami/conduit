import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ConfirmButton } from '../../../../../packages/client/settings/rows';

const meta = {
  title: 'Components/Settings/Confirm button',
  component: ConfirmButton,
  args: { label: 'Reset all', danger: true, onConfirm: fn() },
} satisfies Meta<typeof ConfirmButton>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
