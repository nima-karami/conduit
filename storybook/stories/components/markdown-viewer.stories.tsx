import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { MarkdownViewer } from '../../../webview/components/markdown-viewer';
import { diagramSource, longMarkdownDoc, markdownDoc } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Markdown viewer',
  component: MarkdownViewer,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="termwrap" style={{ height: '100vh' }}>
        <div className="docpanel docpage">
          <div className="docpanel__body">
            <Story />
          </div>
        </div>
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

export const WithDiagram: StoryObj<typeof meta> = {
  args: {
    doc: {
      ...markdownDoc,
      content: `${markdownDoc.content}\n\`\`\`mermaid\n${diagramSource}\`\`\`\n`,
    },
  },
  play: async ({ canvasElement }) => {
    await waitFor(
      () => expect(canvasElement.querySelector('.mermaid-diagram__svg svg')).toBeVisible(),
      { timeout: 10_000 },
    );
  },
};
