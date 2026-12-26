import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { MarkdownImage } from '../../../../packages/client/markdown/markdown-image';
import { markdownDoc } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Markdown image',
  component: MarkdownImage,
  args: {
    docPath: markdownDoc.path,
    alt: 'Release timeline',
    src: 'https://example.com/timeline.png',
  },
} satisfies Meta<typeof MarkdownImage>;
export default meta;

export const Remote: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: /Load image from example.com/ })).toBeVisible();
    await expect(canvas.queryByRole('img')).toBeNull();
  },
};
