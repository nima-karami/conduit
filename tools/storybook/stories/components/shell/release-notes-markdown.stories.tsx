import type { Meta, StoryObj } from '@storybook/react-vite';
import { ReleaseNotesMarkdown } from '../../../../../packages/client/release-notes/release-notes-markdown';
import { LONG_TEXT } from '../../../fixtures/base';
import { releaseBody } from '../../../fixtures/shell';

const meta = {
  title: 'Components/Shell/Release notes Markdown',
  component: ReleaseNotesMarkdown,
  args: { markdown: releaseBody },
} satisfies Meta<typeof ReleaseNotesMarkdown>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Populated: Story = {};
export const Empty: Story = { args: { markdown: '' } };
export const LongNote: Story = { args: { markdown: `### Changed\n\n- ${LONG_TEXT}` } };
export const Formatted: Story = {
  args: {
    markdown:
      '### Updated importer\n\nRun `orchard import` to load **new varieties**.\n\n> Imports preserve existing notes.\n\n[Read the catalogue guide](https://example.com/orchard/guide)',
  },
};

export const UnavailableImage: Story = {
  args: {
    markdown: '### Catalogue preview\n\n![Import results](https://example.com/orchard/import.png)',
  },
};
