import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import {
  PlanCodeBlock,
  PlanDocContext,
} from '../../../../../packages/client/plans/plan-code-block';
import { PlanEditor } from '../../../../../packages/client/plans/plan-editor';
import { LONG_TEXT } from '../../../fixtures/base';

function CodeFence({ source, readOnly = false }: { source: string; readOnly?: boolean }) {
  return (
    <div className="plan" style={{ height: '100vh' }}>
      <div className="plan__body">
        <PlanDocContext.Provider value={{ root: '/demo/orchard', slug: 'catalogue', readOnly }}>
          <PlanEditor
            body={source}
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

const fence = '```javascript\nconst batchSize = 12;\n```';
const meta = {
  title: 'Components/Plans/Plan code block',
  component: PlanCodeBlock,
  parameters: { layout: 'fullscreen' },
  render: () => <CodeFence source={fence} />,
} satisfies Meta<typeof PlanCodeBlock>;
export default meta;

type Story = StoryObj<typeof meta>;
export const JavaScript: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('.plan__code .view-lines')).toHaveTextContent(
        'const batchSize = 12;',
      ),
    );
  },
};
export const PlainText: Story = {
  render: () => <CodeFence source={'```\nImport the orchard catalogue\n```'} />,
};
export const ReadOnly: Story = { render: () => <CodeFence source={fence} readOnly /> };
export const Empty: Story = { render: () => <CodeFence source={'```javascript\n```'} /> };

export const LongLine: Story = {
  render: () => (
    <CodeFence source={`\`\`\`javascript\nconst releaseSummary = '${LONG_TEXT}';\n\`\`\``} />
  ),
};

export const TypeScript: Story = {
  render: () => <CodeFence source={'```typescript\nconst batchSize: number = 12;\n```'} />,
};
