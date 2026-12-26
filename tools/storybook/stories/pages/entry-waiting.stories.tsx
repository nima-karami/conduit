import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { EntryWaiting } from '../../../../packages/client/pages/entry-page';

const meta = {
  title: 'Pages/EntryWaiting',
  component: EntryWaiting,
  parameters: { layout: 'fullscreen' },
  args: { error: null, retry: fn(), own: {} },
} satisfies Meta<typeof EntryWaiting>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = {};
export const Unreachable: Story = { args: { error: 'cloud_unreachable' } };
export const Expired: Story = {
  args: { error: 'expired', own: { expired: 'This code has expired. Run the command again.' } },
};
