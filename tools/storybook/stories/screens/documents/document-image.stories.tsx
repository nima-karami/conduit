import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import type { FileContentDTO } from '../../../../../packages/workspace/protocol';
import { reviewArtwork, reviewImagePath } from '../../../fixtures/review';
import {
  documentHost,
  missingDocument,
  openDocument,
  showDocumentNotice,
  showDocumentWaiting,
} from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Document Image',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const file: FileContentDTO = {
  path: reviewImagePath,
  language: 'plaintext',
  content: '',
  binary: true,
  truncated: false,
  image: reviewArtwork('original'),
};
const open = openDocument(file.path);

export const Populated = screenStory('document-image/populated', {
  host: documentHost(file.path, file),
  open: [open],
  settled: '.docpanel .imgstage__img--ready',
});

export const Loading = screenStory('document-image/loading', {
  host: documentHost(file.path, null),
  open: [open, showDocumentWaiting('Loading…')],
  settled: '.docpanel .still-water__under',
});

export const Missing = screenStory('document-image/missing', {
  host: documentHost(file.path, missingDocument(file)),
  open: [open, showDocumentNotice(/no longer exists/)],
  settled: '.docpanel .viewer__notice',
});

export const TooLarge = screenStory('document-image/too-large', {
  host: documentHost(file.path, {
    ...missingDocument(file),
    binary: true,
    error: 'Image too large to preview (26.1 MB)',
  }),
  open: [open, showDocumentNotice(/Image too large to preview/)],
  settled: '.docpanel .viewer__notice',
});
