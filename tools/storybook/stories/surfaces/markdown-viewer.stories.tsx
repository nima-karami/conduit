import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { MarkdownViewer } from '../../../../packages/client/markdown/markdown-viewer';
import { diagramSource, longMarkdownDoc, markdownDoc } from '../../fixtures/viewers';
import type { StoryHostSpec } from '../../host/story-host';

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
    // The editor mounts its page after the viewer does.
    await expect(
      await canvas.findByRole('heading', { level: 1 }, { timeout: 10_000 }),
    ).toHaveTextContent('Orchard release checklist');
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

export const LinksAndImages: StoryObj<typeof meta> = {
  args: {
    doc: {
      ...markdownDoc,
      content:
        '# Release resources\n\n[Inventory notes](./inventory.md)\n\n![Packing shed](./packing.svg)',
    },
  },
  parameters: {
    host: {
      on: {
        'md:image': ({ requestId }, emit) =>
          emit({
            type: 'md:imageResult',
            requestId,
            dataUrl:
              'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%2260%22%3E%3Crect width=%22120%22 height=%2260%22 fill=%22seagreen%22/%3E%3C/svg%3E',
          }),
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Inventory notes')).toBeVisible();
    await waitFor(() => {
      const image = canvas.getByRole('img', { name: 'Packing shed' });
      expect(image).toHaveAttribute('src', expect.stringContaining('data:image/svg+xml'));
      expect(image).toBeVisible();
    });
  },
};
/** A file of another machine can't be edited here, so it is drawn rather than opened in the editor. */
export const OfAnotherMachine: StoryObj<typeof meta> = {
  args: {
    doc: {
      ...markdownDoc,
      readOnlyReason: 'remote',
      content: '## Release steps\n\nSee the [inventory](./inventory.md).\n\n```sh\nnpm test\n```\n',
    },
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('inventory')).toBeVisible();
    await expect(canvas.getByRole('heading', { level: 2 }).querySelector('a')).not.toBeNull();
    await expect(canvas.getByRole('button', { name: /copy/i })).toBeInTheDocument();
  },
};
