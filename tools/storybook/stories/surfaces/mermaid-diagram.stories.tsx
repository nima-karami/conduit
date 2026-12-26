import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { MermaidDiagram } from '../../../../packages/client/diagrams/mermaid-diagram';
import { LONG_TEXT } from '../../fixtures/base';
import { ViewerLifecycle } from '../../fixtures/viewer-lifecycle';
import { diagramSource } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Mermaid diagram',
  component: MermaidDiagram,
  decorators: [
    (Story) => (
      <ViewerLifecycle>
        <Story />
      </ViewerLifecycle>
    ),
  ],
  args: { source: diagramSource },
  play: async ({ canvasElement }) => {
    await waitFor(
      () => expect(canvasElement.querySelector('.mermaid-diagram__svg svg')).toBeVisible(),
      { timeout: 10_000 },
    );
  },
} satisfies Meta<typeof MermaidDiagram>;
export default meta;

export const Flowchart: StoryObj<typeof meta> = {};
export const LongLabel: StoryObj<typeof meta> = {
  args: { source: `flowchart LR\nA["${LONG_TEXT}"] --> B[Publish catalogue]` },
};
export const Empty: StoryObj<typeof meta> = {
  args: { source: '' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Empty diagram')).toBeVisible();
  },
};
export const Invalid: StoryObj<typeof meta> = {
  args: { source: 'flowchart LR\nA[' },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('.mermaid-error')).toBeVisible());
  },
};
