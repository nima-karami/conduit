import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { MarkdownViewer } from '../../../webview/components/markdown-viewer';
import { longMarkdownDoc, markdownDoc } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Markdown viewer',
  component: MarkdownViewer,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: { doc: markdownDoc, onOpenFile: fn() },
} satisfies Meta<typeof MarkdownViewer>;
export default meta;

export const Rendered: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Orchard release checklist',
    );
  },
};
export const Source: StoryObj<typeof meta> = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'View source' }));
    await waitFor(
      () => {
        const lines = canvasElement.querySelector('.monaco-editor .view-lines');
        expect(lines).toBeVisible();
        expect(lines).toHaveTextContent('Orchard release checklist');
      },
      { timeout: 10_000 },
    );
  },
};
export const LongText: StoryObj<typeof meta> = { args: { doc: longMarkdownDoc } };
export const Empty: StoryObj<typeof meta> = { args: { doc: { ...markdownDoc, content: '' } } };
