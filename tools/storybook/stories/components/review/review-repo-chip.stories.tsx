import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { ReviewRepoChip } from '../../../../../packages/client/review/review-repo-chip';
import { demoHome } from '../../../fixtures/base';

const longName = 'Invitation and workspace administration documentation';
const meta = {
  component: ReviewRepoChip,
  title: 'Components/Review/ReviewRepoChip',
  parameters: { layout: 'centered' },
  args: {
    label: 'All repos',
    title: 'Review repositories',
    compact: false,
    onPick: fn(),
    rows: [
      { root: null, label: 'All repos', checked: true, hint: '3 files' },
      { root: demoHome, label: 'Compass', checked: false, hint: '2 files' },
      { root: '/demo/compass-docs', label: longName, checked: false, hint: '1 file' },
    ],
  },
} satisfies Meta<typeof ReviewRepoChip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AllRepos: Story = {};
export const Compact: Story = { args: { compact: true } };
export const PinnedLongName: Story = {
  args: {
    label: longName,
    rows: meta.args.rows.map((row) => ({ ...row, checked: row.label === longName })),
  },
};
export const Open: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button'));
  },
};
