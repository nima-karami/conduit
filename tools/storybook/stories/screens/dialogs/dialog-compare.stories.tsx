import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { compareHost, openCompare } from '../../../fixtures/screens-people';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Compare dialog',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('dialog-compare/populated', {
  host: compareHost(false),
  open: [openCompare],
  settled: '.compare-dialog:has(.compare-dialog__slots):not(:has(.compare-dialog__loading))',
});

export const RefsUnavailable = screenStory('dialog-compare/error', {
  host: compareHost(true),
  open: [openCompare],
  // See compare-dialog.tsx LOAD_TIMEOUT_MS for the ref request deadline.
  settleMs: 12_000,
  settled: '.compare-dialog__status--error',
});
