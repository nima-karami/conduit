import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { PlanView } from '../../../webview/components/plan-view';
import { LONG_TEXT } from '../../fixtures/base';
import { orchardComments, orchardPlan } from '../../fixtures/plans';
import type { StoryHostSpec } from '../../host/story-host';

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
  parameters: { host: { on: { 'plan:load': fn() } } satisfies StoryHostSpec },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('status', { name: 'Loading plan' })).toBeVisible(),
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
