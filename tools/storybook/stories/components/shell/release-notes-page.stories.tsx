import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { ReleaseNotesPage } from '../../../../../packages/client/release-notes/release-notes-page';
import { LONG_TEXT } from '../../../fixtures/base';
import { shellChangelog } from '../../../fixtures/shell';
import type { StoryHostSpec } from '../../../host/story-host';

const releaseHost = (readChangelog: () => Promise<string | null>): StoryHostSpec => ({
  bridge: { readChangelog },
});
const meta = {
  title: 'Components/Shell/Release notes page',
  component: ReleaseNotesPage,
  parameters: { layout: 'fullscreen', host: releaseHost(async () => shellChangelog) },
} satisfies Meta<typeof ReleaseNotesPage>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Published: Story = {
  play: async ({ canvas }) => {
    expect(
      await canvas.findByText('Preview the orchard catalogue before publishing.'),
    ).toBeVisible();
    expect(await canvas.findByText('Import a catalogue from a spreadsheet.')).toBeVisible();
  },
};
export const Loading: Story = {
  parameters: { host: releaseHost(() => new Promise(() => {})) },
};
export const Empty: Story = { parameters: { host: releaseHost(async () => null) } };
export const ReadError: Story = {
  parameters: {
    host: releaseHost(async () => {
      throw new Error('Release notes could not be read');
    }),
  },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-release-notes="failed"]')).toBeVisible(),
    );
  },
};
export const LongNote: Story = {
  parameters: { host: releaseHost(async () => `${shellChangelog}\n- ${LONG_TEXT}`) },
};

export const UnpublishedAndEmpty: Story = {
  parameters: {
    host: releaseHost(async () => '# Changelog\n\n## [Unreleased]\n\n## [1.4.0] - 2026-01-12\n'),
  },
};
