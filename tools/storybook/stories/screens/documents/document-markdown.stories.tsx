import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import {
  documentHost,
  missingDocument,
  openDocument,
  showDocumentNotice,
  showDocumentWaiting,
  showTruncatedDocumentBanner,
} from '../../../fixtures/screens-work';
import { markdownDoc as file } from '../../../fixtures/viewers';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Document Markdown',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = openDocument(file.path);

export const Populated = screenStory('document-markdown/populated', {
  host: documentHost(file.path, file),
  open: [open],
  settled: '.docpanel .markdown h1',
});

export const Loading = screenStory('document-markdown/loading', {
  host: documentHost(file.path, null),
  open: [open, showDocumentWaiting('Loading…')],
  settled: '.docpanel .still-water__under',
});

export const Missing = screenStory('document-markdown/missing', {
  host: documentHost(file.path, missingDocument(file)),
  open: [open, showDocumentNotice(/no longer exists/)],
  settled: '.docpanel .viewer__notice',
});

export const TooLarge = screenStory('document-markdown/too-large', {
  host: documentHost(file.path, { ...file, truncated: true }),
  open: [
    open,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'View source' }));
    },
    showTruncatedDocumentBanner,
  ],
  settled: '.docpanel .viewer__banner[role="note"]',
});
