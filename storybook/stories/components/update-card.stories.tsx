import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { UpdateCard } from '../../../webview/components/update-card';

const meta = {
  title: 'Components/Shell/Update card',
  component: UpdateCard,
  args: {
    status: { type: 'updateStatus', status: 'available', version: '1.4.0' },
    dismissed: false,
    onDismiss: fn(),
    onWhatsNew: fn(),
  },
} satisfies Meta<typeof UpdateCard>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Available: Story = {};
export const Downloading: Story = {
  args: { status: { ...meta.args.status, status: 'downloading', percent: 42 } },
};
export const ReadyToRestart: Story = { args: { status: { ...meta.args.status, status: 'ready' } } };
export const Dismissed: Story = { args: { dismissed: true } };
export const Hidden: Story = { args: { hidden: true } };
export const ReadyWithReleaseNotes: Story = {
  args: {
    status: {
      ...meta.args.status,
      status: 'ready',
      releaseNotes: 'Preview the catalogue before publishing.',
    },
  },
};
export const RefusedByMacOS: Story = {
  args: { status: { ...meta.args.status, status: 'refused' } },
};
export const CheckingInSettings: Story = {
  args: { status: { type: 'updateStatus', status: 'checking' } },
};
