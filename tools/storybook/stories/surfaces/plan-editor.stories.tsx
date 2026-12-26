import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { PlanEditor } from '../../../../packages/client/plans/plan-editor';
import { splitPlan } from '../../../../packages/workspace/plans/plan-blocks';
import { LONG_TEXT } from '../../fixtures/base';
import { ViewerLifecycle } from '../../fixtures/viewer-lifecycle';
import { planBody } from '../../fixtures/viewers';

const meta = {
  title: 'Surfaces/Plan editor',
  component: PlanEditor,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="plan" style={{ height: '100vh' }}>
        <ViewerLifecycle>
          <div className="plan__body" style={{ height: '100%' }}>
            <Story />
          </div>
        </ViewerLifecycle>
      </div>
    ),
  ],
  args: {
    body: planBody,
    agentChanged: new Set<string>(),
    readOnly: false,
    fileReadOnly: false,
    onBody: fn(),
    onBodyRefused: fn(),
    onDirty: fn(),
    onBlockFocus: fn(),
  },
} satisfies Meta<typeof PlanEditor>;
export default meta;

export const Editing: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        expect(canvasElement.querySelector('.ProseMirror[contenteditable="true"]')).toBeVisible();
      },
      { timeout: 10_000 },
    );
  },
};
export const ReadOnly: StoryObj<typeof meta> = { args: { readOnly: true, fileReadOnly: true } };
export const LongText: StoryObj<typeof meta> = {
  args: { body: `# Orchard release\n\n${LONG_TEXT}` },
};
export const Empty: StoryObj<typeof meta> = { args: { body: '' } };

const planWithCode = `${planBody}\n\`\`\`javascript\nconst crateCount = 12;\n\`\`\`\n`;

export const CodeFence: StoryObj<typeof meta> = {
  args: { body: planWithCode },
  play: async ({ canvasElement }) => {
    await waitFor(
      () =>
        expect(canvasElement.querySelector('.plan__code .view-lines')).toHaveTextContent(
          'const crateCount = 12;',
        ),
      { timeout: 10_000 },
    );
  },
};

export const AgentChanged: StoryObj<typeof meta> = {
  args: {
    agentChanged: new Set(
      splitPlan(planBody)
        .blocks.filter(({ source }) => source.includes('Review the catalogue'))
        .map(({ hash }) => hash),
    ),
  },
  play: async ({ canvasElement }) => {
    await waitFor(
      () =>
        expect(canvasElement.querySelector('[data-changed="true"]')).toHaveTextContent(
          'Review the catalogue',
        ),
      { timeout: 10_000 },
    );
  },
};
