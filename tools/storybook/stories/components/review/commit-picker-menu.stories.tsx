import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { fn, userEvent } from 'storybook/test';
import { CommitPickerMenu } from '../../../../../packages/client/source-control/commit-picker-menu';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { reviewCommit, reviewHistoryHost } from '../../../fixtures/review';

const meta = {
  component: CommitPickerMenu,
  title: 'Components/Review/CommitPickerMenu',
  parameters: { layout: 'centered', host: reviewHistoryHost('ready') },
  render: function PickerExample(args) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    return (
      <>
        <button
          className="btn"
          type="button"
          ref={triggerRef}
          onClick={() => setOpen(true)}
          aria-expanded={open}
        >
          Review source
        </button>
        {open && (
          <CommitPickerMenu
            {...args}
            triggerRef={triggerRef}
            onClose={() => {
              setOpen(false);
              args.onClose();
            }}
          />
        )}
      </>
    );
  },
  args: {
    sessionId: demoActiveSessionId,
    repoRoot: demoHome,
    triggerRef: { current: null },
    onSelect: fn(),
    onClose: fn(),
    onOpenCompare: fn(),
  },
} satisfies Meta<typeof CommitPickerMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review source' }));
  },
};
export const Empty: Story = { ...Populated, parameters: { host: reviewHistoryHost('empty') } };
export const Loading: Story = { ...Populated, parameters: { host: reviewHistoryHost('loading') } };
export const SelectedCommit: Story = {
  ...Populated,
  args: { source: { kind: 'commit', sha: reviewCommit.sha, subject: reviewCommit.subject } },
};
