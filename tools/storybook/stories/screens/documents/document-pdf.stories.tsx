import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import {
  documentHost,
  missingDocument,
  openDocument,
  showDocumentNotice,
  showDocumentWaiting,
} from '../../../fixtures/screens-work';
import { pdfDoc as file } from '../../../fixtures/viewers';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Document PDF',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = openDocument(file.path);

export const Populated = screenStory('document-pdf/populated', {
  host: documentHost(file.path, file),
  open: [open],
  settled: '.docpanel .pdfview__canvas',
});

export const Loading = screenStory('document-pdf/loading', {
  host: documentHost(file.path, null),
  open: [open, showDocumentWaiting('Loading…')],
  settled: '.docpanel .still-water__under',
});

export const Missing = screenStory('document-pdf/missing', {
  host: documentHost(file.path, missingDocument(file)),
  open: [open, showDocumentNotice(/no longer exists/)],
  settled: '.docpanel .viewer__notice',
});

export const TooLarge = screenStory('document-pdf/too-large', {
  host: documentHost(file.path, {
    ...missingDocument(file),
    binary: true,
    error:
      'PDF too large to preview (51.0 MB; the in-app viewer limit is 50 MB). Open it in your system PDF app instead.',
  }),
  open: [open, showDocumentNotice(/PDF too large to preview/)],
  settled: '.docpanel .viewer__notice',
});
