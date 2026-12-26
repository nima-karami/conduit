import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { MarkdownEditor } from '../../../../packages/client/markdown/markdown-editor';
import { markdownDoc } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Markdown editor',
  component: MarkdownEditor,
  args: {
    path: markdownDoc.path,
    text: markdownDoc.content,
    readOnly: false,
    onText: fn(),
    onRefused: fn(),
    onLinkActivate: fn(),
    onDocChanged: fn(),
  },
} satisfies Meta<typeof MarkdownEditor>;
export default meta;

export const Editable: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    const heading = await canvas.findByRole('heading', { level: 1 });
    await expect(heading).toHaveTextContent('Orchard release checklist');
    await expect(heading.isContentEditable).toBe(true);
  },
};

export const ReadOnly: StoryObj<typeof meta> = {
  args: { readOnly: true },
  play: async ({ canvas }) => {
    const heading = await canvas.findByRole('heading', { level: 1 });
    await expect(heading.isContentEditable).toBe(false);
  },
};
export const RawParts: StoryObj<typeof meta> = {
  args: {
    text: '---\ntitle: Orchard\nowner: Alex\n---\n\n<details><summary>Notes</summary>Keep.</details>\n\n```sh\nnpm test\n```\n',
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('owner')).toBeVisible();
    await expect(await canvas.findByText('Notes')).toBeVisible();
    await expect(await canvas.findByRole('button', { name: /copy/i })).toBeInTheDocument();
  },
};
