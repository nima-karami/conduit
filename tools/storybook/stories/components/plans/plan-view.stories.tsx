import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { writePlan } from '../../../../../packages/client/plans/plan-store';
import { PlanView } from '../../../../../packages/client/plans/plan-view';
import { LONG_TEXT } from '../../../fixtures/base';
import { orchardComments, orchardPlan } from '../../../fixtures/plans';
import type { StoryHostSpec } from '../../../host/story-host';

const root = '/demo/orchard';
const path = `${root}/.conduit/plans/catalogue.md`;

function planHost(markdown: string | null): StoryHostSpec {
  return {
    on: {
      'plan:load': ({ root, slug }, emit) => {
        emit({ type: 'plan:doc', root, slug, markdown, origin: 'load' });
        emit({
          type: 'plan:comments',
          root,
          slug,
          comments: {
            version: 1,
            comments: orchardComments.map(({ comment }) => comment),
          },
          origin: 'load',
        });
      },
    },
  };
}

const meta = {
  title: 'Components/Plans/Plan view',
  component: PlanView,
  parameters: { layout: 'fullscreen', host: planHost(orchardPlan) },
  args: {
    root,
    doc: {
      id: `file:${path}`,
      kind: 'file',
      path,
      title: 'catalogue.md',
      sessionId: 'orchard-import',
    },
    viewStateId: 'catalogue',
    onClose: fn(),
  },
} satisfies Meta<typeof PlanView>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Populated: Story = {
  play: async ({ canvas }) => expect(await canvas.findByText('Catalogue release')).toBeVisible(),
};
export const Loading: Story = {
  // It has nothing in it to be tall with: the pane around it gives the height.
  decorators: [
    (Story) => (
      <div style={{ height: 640 }}>
        <Story />
      </div>
    ),
  ],
  parameters: { host: { on: { 'plan:load': fn() } } satisfies StoryHostSpec },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Loading plan', undefined, { timeout: 3000 })).toHaveAttribute(
      'role',
      'status',
    ),
};
export const LoadError: Story = {
  parameters: {
    host: {
      on: {
        'plan:load': ({ root, slug }, emit) =>
          emit({
            type: 'plan:error',
            root,
            slug,
            op: 'load',
            message: 'The plan exceeds the file size limit.',
          }),
      },
    } satisfies StoryHostSpec,
  },
};
export const Missing: Story = { parameters: { host: planHost(null) } };
export const Empty: Story = { parameters: { host: planHost('') } };
export const LongText: Story = { parameters: { host: planHost(`${orchardPlan}\n\n${LONG_TEXT}`) } };

export const InvalidPlanName: Story = {
  args: {
    doc: {
      ...meta.args.doc,
      path: `${root}/.conduit/plans/Orchard catalogue.md`,
      title: 'Orchard catalogue.md',
    },
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Copy path' })).toBeVisible(),
};
export const Source: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Source' }));
    await expect(canvasElement.querySelector('.plan__body .monaco-editor')).toBeVisible();
  },
};
export const LoadErrorReadingSource: Story = {
  parameters: LoadError.parameters,
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Open as text' }));
    await expect(await canvas.findByText('Reading the file…')).toBeVisible();
  },
};
export const LoadErrorWithBinaryFile: Story = {
  ...LoadErrorReadingSource,
  args: { file: { path, content: '', language: '', truncated: false, binary: true } },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Open as text' }));
    await expect(await canvas.findByText(/this file is binary/)).toBeVisible();
  },
};

function writeScenario(
  response: NonNullable<NonNullable<StoryHostSpec['on']>['plan:write']>,
): StoryHostSpec {
  return { on: { ...planHost(orchardPlan).on, 'plan:write': response } };
}
async function submitPlanWrite(canvas: Parameters<NonNullable<Story['play']>>[0]['canvas']) {
  await canvas.findByText('Catalogue release');
  writePlan(root, 'catalogue', `${orchardPlan}\n\nRecord the review outcome.`);
}
export const SaveFailed: Story = {
  parameters: {
    host: writeScenario(({ root, slug }, emit) =>
      emit({ type: 'plan:error', root, slug, op: 'write', message: 'The workspace disk is full.' }),
    ),
  },
  play: async ({ canvas }) => {
    await submitPlanWrite(canvas);
    await expect(await canvas.findByRole('button', { name: 'Retry' })).toBeVisible();
  },
};
export const ReadOnlyAfterWrite: Story = {
  parameters: {
    host: writeScenario(({ root, slug }, emit) =>
      emit({ type: 'plan:error', root, slug, op: 'write', message: 'EACCES: permission denied' }),
    ),
  },
  play: async ({ canvas }) => {
    await submitPlanWrite(canvas);
    await expect(await canvas.findByText('This file is read-only.')).toBeVisible();
  },
};
export const ConcurrentAgentEdit: Story = {
  parameters: {
    host: writeScenario(({ root, slug }, emit) =>
      emit({
        type: 'plan:doc',
        root,
        slug,
        markdown: `${orchardPlan}\n\nThe agent added a preview audit.`,
        origin: 'external',
      }),
    ),
  },
  play: async ({ canvas }) => {
    await submitPlanWrite(canvas);
    await expect(await canvas.findByRole('alertdialog')).toBeVisible();
  },
};

export const Saving: Story = {
  parameters: { host: writeScenario(fn()) },
  play: async ({ canvas, canvasElement }) => {
    await submitPlanWrite(canvas);
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-plan-save="saving"]')).toBeVisible(),
    );
  },
};
export const AgentChanges: Story = {
  parameters: {
    host: {
      on: {
        'plan:load': (message, emit) => {
          planHost(orchardPlan).on?.['plan:load']?.(message, emit);
          emit({
            type: 'plan:doc',
            root: message.root,
            slug: message.slug,
            markdown: orchardPlan.replace(
              'Publish the updated catalogue',
              'Publish the reviewed catalogue',
            ),
            origin: 'external',
          });
        },
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('.plan__changed')).toHaveTextContent(
        '1 block changed by the agent',
      ),
    );
  },
};
