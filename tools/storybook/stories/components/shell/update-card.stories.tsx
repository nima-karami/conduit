import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { UpdateCard } from '../../../../../packages/client/release-notes/update-card';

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

const rawFeedError = [
  'Cannot find latest-mac.yml in the latest release artifacts (https://example.com/conduit/releases/download/v1.4.0/latest-mac.yml): HttpError: 404',
  '"method: GET url: https://example.com/conduit/releases/download/v1.4.0/latest-mac.yml"',
  'Headers: {',
  "  \"content-security-policy\": \"default-src 'none'; base-uri 'self'; connect-src 'self'\"",
  '}',
  '    at createHttpError (/Applications/Conduit.app/Contents/Resources/app.asar/out/main.js:1:1)',
].join('\n');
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
export const InstallFailed: Story = {
  args: {
    status: {
      ...meta.args.status,
      status: 'error',
      installing: true,
      message: "Conduit couldn't install the update. The details are in the log.",
    },
  },
};
export const InstallFailedLongMessage: Story = {
  args: {
    status: { ...meta.args.status, status: 'error', installing: true, message: rawFeedError },
  },
};
export const CheckingInSettings: Story = {
  args: { status: { type: 'updateStatus', status: 'checking' } },
};
