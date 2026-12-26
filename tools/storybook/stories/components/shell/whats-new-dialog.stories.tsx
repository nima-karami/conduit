import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { WhatsNewDialog } from '../../../../../packages/client/release-notes/whats-new-dialog';
import { LONG_TEXT } from '../../../fixtures/base';
import { releaseBody } from '../../../fixtures/shell';

const meta = {
  title: 'Components/Shell/What’s new dialog',
  component: WhatsNewDialog,
  args: {
    release: { version: '1.4.0', notes: releaseBody, currentVersion: '1.3.0' },
    ready: false,
    onClose: fn(),
    onShowAllNotes: fn(),
  },
} satisfies Meta<typeof WhatsNewDialog>;
export default meta;

type Story = StoryObj<typeof meta>;
export const PreviewRelease: Story = {};
export const ReadyToRestart: Story = { args: { ready: true } };
export const NoNotes: Story = { args: { release: { ...meta.args.release, notes: '' } } };
export const LongNotes: Story = {
  args: { release: { ...meta.args.release, notes: `${releaseBody}\n- ${LONG_TEXT}` } },
};
export const InstalledRelease: Story = {
  args: { release: { version: '1.4.0', notes: releaseBody } },
};
