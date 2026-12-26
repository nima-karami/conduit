import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { PlanDocContext } from '../../../../../packages/client/plans/plan-code-block';
import { PlanEditor } from '../../../../../packages/client/plans/plan-editor';
import { PlanFlowBlock } from '../../../../../packages/client/plans/plan-flow-block';
import { LONG_TEXT } from '../../../fixtures/base';
import { orchardFlow } from '../../../fixtures/plans';

function FlowFence({ source, readOnly = false }: { source: string; readOnly?: boolean }) {
  return (
    <div className="plan" style={{ height: '100vh' }}>
      <div className="plan__body">
        <PlanDocContext.Provider value={{ root: '/demo/orchard', slug: 'catalogue', readOnly }}>
          <PlanEditor
            body={`\`\`\`mermaid\n${source}\n\`\`\``}
            agentChanged={new Set<string>()}
            readOnly={readOnly}
            fileReadOnly={readOnly}
            onBody={fn()}
            onBodyRefused={fn()}
            onDirty={fn()}
            onBlockFocus={fn()}
          />
        </PlanDocContext.Provider>
      </div>
    </div>
  );
}

const sequence = 'sequenceDiagram\nImporter->>Catalogue: Publish varieties';
const meta = {
  title: 'Components/Plans/Plan flow block',
  component: PlanFlowBlock,
  parameters: { layout: 'fullscreen' },
  render: () => <FlowFence source={orchardFlow} />,
} satisfies Meta<typeof PlanFlowBlock>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Flowchart: Story = {
  // The canvas keeps a node hidden until it has measured it.
  play: async ({ canvas }) =>
    waitFor(() => expect(canvas.getByText('Validate varieties')).toBeVisible()),
};
export const ReadOnly: Story = { render: () => <FlowFence source={orchardFlow} readOnly /> };
export const PreviewOnlySyntax: Story = { render: () => <FlowFence source={sequence} /> };
export const TextEditor: Story = {
  render: PreviewOnlySyntax.render,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Edit as text' }));
    await expect(canvas.getByRole('textbox', { name: 'Diagram source' })).toHaveValue(sequence);
  },
};
export const LongLabel: Story = {
  render: () => <FlowFence source={`flowchart LR\nA["${LONG_TEXT}"] --> B[Publish preview]`} />,
};

export const Empty: Story = { render: () => <FlowFence source="" /> };

export const ReadOnlySource: Story = {
  render: () => <FlowFence source={orchardFlow} readOnly />,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Edit as text' }));
    await expect(canvas.getByRole('textbox', { name: 'Diagram source' })).toHaveAttribute(
      'readonly',
    );
  },
};
