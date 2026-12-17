import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { FlowEditor } from '../../../webview/components/flow-editor';
import { LONG_TEXT } from '../../fixtures/base';
import { flowGraph, orchardFlow } from '../../fixtures/plans';

const meta = {
  title: 'Components/Plans/Flow editor',
  component: FlowEditor,
  args: {
    graph: flowGraph(orchardFlow),
    readOnly: false,
    onEdits: fn(() => 'gone' as const),
    onEditAsText: fn(),
    onLeave: fn(),
  },
} satisfies Meta<typeof FlowEditor>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Editable: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('Validate varieties')).toBeVisible());
  },
};
export const ReadOnly: Story = { args: { readOnly: true } };
export const Empty: Story = {
  args: { graph: { keyword: 'flowchart', direction: 'LR', nodes: [], edges: [], subgraphs: [] } },
};
export const LongLabel: Story = {
  args: { graph: flowGraph(`flowchart LR\nA["${LONG_TEXT}"] --> B[Publish preview]`) },
};
