import type { Meta, StoryObj } from '@storybook/react-vite';
import mermaid from 'mermaid';
import { useEffect, useState } from 'react';
import { fn, userEvent, waitFor, within } from 'storybook/test';
import { buildMermaidConfig } from '../../../../../packages/client/diagrams/mermaid-theme';
import { MermaidZoomOverlay } from '../../../../../packages/client/diagrams/mermaid-zoom-overlay';
import { diagramSource } from '../../../fixtures/viewers';

const meta = {
  component: MermaidZoomOverlay,
  title: 'Components/Editor/MermaidZoomOverlay',
  parameters: { layout: 'fullscreen' },
  render: function ZoomExample(args) {
    const [image, setImage] = useState('');
    const [failure, setFailure] = useState<Error | null>(null);
    useEffect(() => {
      let active = true;
      mermaid.initialize(buildMermaidConfig(getComputedStyle(document.documentElement)));
      void mermaid.render('orchard-inventory-flow', diagramSource).then(
        ({ svg }) => {
          if (active) setImage(svg);
        },
        (error: Error) => {
          if (active) setFailure(error);
        },
      );
      return () => {
        active = false;
      };
    }, []);
    if (failure) throw failure;
    return (
      <div aria-busy={!image}>{image && <MermaidZoomOverlay {...args} svgHtml={image} />}</div>
    );
  },
  args: { svgHtml: '', onClose: fn() },
} satisfies Meta<typeof MermaidZoomOverlay>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Fit: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await waitFor(() => body.getByRole('dialog', { name: 'Diagram viewer' }));
  },
};
export const Zoomed: Story = {
  parameters: { pans: '.mermaid-zoom__stage--pannable' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const zoom = await body.findByRole('button', { name: 'Zoom in' });
    await userEvent.click(zoom);
  },
};
