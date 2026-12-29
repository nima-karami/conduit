import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { reviewDiff } from '../../../fixtures/review';
import {
  diffHost,
  openChangedFile,
  showDocumentNotice,
  showDocumentWaiting,
} from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Document diff',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('document-diff/populated', {
  host: diffHost(reviewDiff),
  open: [openChangedFile],
  settled: '.docpanel .monaco-diff-editor',
});

export const Loading = screenStory('document-diff/loading', {
  host: diffHost(null),
  open: [openChangedFile, showDocumentWaiting('Loading diff…')],
  settled: '.docpanel .still-water__under',
});

export const Missing = screenStory('document-diff/missing', {
  host: diffHost({ ...reviewDiff, work: '' }, true),
  open: [openChangedFile],
  settled: 'body:has(#right-pane .change--active .change__kind--D) .docpanel .monaco-diff-editor',
});

export const TooLarge = screenStory('document-diff/too-large', {
  host: diffHost({ ...reviewDiff, head: '', work: '', oversize: { bytes: 3 * 1024 * 1024 } }),
  open: [openChangedFile, showDocumentNotice(/too large to diff/)],
  settled: '.docpanel .viewer__notice--stacked',
});
