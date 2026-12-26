import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { noticeHost } from '../../../fixtures/screens-people';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Floating stack',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('floating-stack/populated', {
  host: noticeHost(),
  settled: '[data-toast-stack] [data-post-update-toast]',
});

export const SeveralAtOnce = screenStory('floating-stack/several-at-once', {
  host: noticeHost(true),
  settled: '[data-toast-stack]:has([data-post-update-toast]) [data-update-toast]',
});
