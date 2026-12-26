import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { CompareDialog } from '../../../../../packages/client/source-control/compare-dialog';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { reviewBranch, reviewHistoryFailedHost, reviewHistoryHost } from '../../../fixtures/review';

const meta = {
  component: CompareDialog,
  title: 'Components/Review/CompareDialog',
  parameters: { layout: 'fullscreen', host: reviewHistoryHost('ready') },
  args: { sessionId: demoActiveSessionId, repoRoot: demoHome, onCompare: fn(), onCancel: fn() },
} satisfies Meta<typeof CompareDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ChooseRefs: Story = {};
export const Loading: Story = { parameters: { host: reviewHistoryHost('loading') } };
export const RefsFailed: Story = { parameters: { host: reviewHistoryHost('error') } };
export const HistoryFailed: Story = { parameters: { host: reviewHistoryFailedHost } };
export const EditingRange: Story = {
  args: {
    source: {
      kind: 'range',
      base: { kind: 'branch', ref: 'main' },
      head: { kind: 'branch', ref: reviewBranch },
    },
  },
};
