import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { openRight, workHost, workSnapshot } from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Right Changes',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [(page: HTMLElement) => openRight(page, 'Changes')];

export const Populated = screenStory('right-changes/populated', {
  host: workHost({ snapshot: workSnapshot }),
  open,
  settled: '#right-pane .change .change__file',
});

export const TwoFolders = screenStory('right-changes/two-folders', {
  host: workHost({
    snapshot: workSnapshot,
    attached: '/demo/payments-gateway-integration-service',
  }),
  open,
  settled: '#right-pane .repo-head__list ~ .repo-head__list .change .change__file',
});

export const Empty = screenStory('right-changes/empty', {
  host: workHost({ snapshot: { ...workSnapshot, changes: [] } }),
  open,
  settled: '#right-pane .rightpane__scroll .emptystate',
});

export const Loading = screenStory('right-changes/loading', {
  host: workHost({ snapshot: null }),
  open,
  settled: '#right-pane .changes__header-summary[title="Loading…"]',
});

export const Unavailable = screenStory('right-changes/error', {
  host: workHost({ snapshot: { ...workSnapshot, changes: [], error: 'timeout' } }),
  open,
  settled: '#right-pane .repo-head__error',
});
