import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { FlowEditor } from '../../../../../packages/client/plans/flow-editor';
import { LONG_TEXT } from '../../../fixtures/base';
import { flowGraph, orchardFlow } from '../../../fixtures/plans';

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

export const AddNodeRefused: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add node' }));
    await expect(
      await canvas.findByText('The diagram changed underneath the editor — try again'),
    ).toBeVisible();
  },
};
export const WithSubgraph: Story = {
  args: {
    graph: flowGraph(
      'flowchart LR\nsubgraph check[Quality checks]\nA[Read import] --> B{Valid rows?}\nend\nB --> C[Publish catalogue]',
    ),
  },
};

async function openNodeMenu(
  canvas: Parameters<NonNullable<Story['play']>>[0]['canvas'],
  canvasElement: HTMLElement,
) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.pointer({
    target: await canvas.findByText('Validate varieties'),
    keys: '[MouseRight]',
  });
  const menu = await body.findByRole('menu');
  await waitFor(() => expect(menu).toBeVisible());
  return { body, menu };
}
export const ConnectNodePicker: Story = {
  play: async ({ canvas, canvasElement }) => {
    const { body, menu } = await openNodeMenu(canvas, canvasElement);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Connect to/ }));
    const picker = await body.findByRole('listbox', { name: 'Connect to…' });
    await waitFor(() => expect(picker).toBeVisible());
  },
};

export const EditNodeLabel: Story = {
  play: async ({ canvas }) => {
    await userEvent.dblClick(await canvas.findByText('Validate varieties'));
    await expect(await canvas.findByDisplayValue('Validate varieties')).toBeVisible();
  },
};
