import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { editorCode as file } from '../../../fixtures/editor';
import {
  documentHost,
  missingDocument,
  openDocument,
  showDocumentNotice,
  showDocumentWaiting,
  showTruncatedDocumentBanner,
} from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Document File',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = openDocument(file.path);

export const Populated = screenStory('document-file/populated', {
  host: documentHost(file.path, file),
  open: [open],
  settled: '.docpanel .monaco-editor',
});

export const Loading = screenStory('document-file/loading', {
  host: documentHost(file.path, null),
  open: [open, showDocumentWaiting('Loading…')],
  settled: '.docpanel .still-water__under',
});

export const Missing = screenStory('document-file/missing', {
  host: documentHost(file.path, missingDocument(file)),
  open: [open, showDocumentNotice(/no longer exists/)],
  settled: '.docpanel .viewer__notice',
});

export const TooLarge = screenStory('document-file/too-large', {
  host: documentHost(file.path, { ...file, truncated: true }),
  open: [open, showTruncatedDocumentBanner],
  settled: '.docpanel .viewer__banner[role="note"]',
});
