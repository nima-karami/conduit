import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { fn, userEvent } from 'storybook/test';
import { RepoPickerMenu } from '../../../webview/components/repo-picker-menu';
import { demoHome } from '../../fixtures/base';

const meta = {
  component: RepoPickerMenu,
  title: 'Components/Review/RepoPickerMenu',
  parameters: { layout: 'centered' },
  render: function RepoPickerExample(args) {
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    return (
      <>
        <button
          type="button"
          className="btn"
          ref={triggerRef}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Repository
        </button>
        {open && (
          <RepoPickerMenu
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
    rows: [
      { root: demoHome, name: 'Compass', tag: 'home', checked: false },
      {
        root: '/demo/compass-docs',
        name: 'Invitation and workspace administration documentation',
        tag: 'attached',
        sub: '/demo/compass-docs',
        checked: false,
      },
    ],
    auto: { label: 'Auto', checked: true },
    footer: { label: 'Show all repositories', onPick: fn() },
    triggerRef: { current: null },
    ariaLabel: 'Choose repository',
    onPick: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof RepoPickerMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AutoSelected: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Repository' }));
  },
};
export const ExplicitSelection: Story = {
  ...AutoSelected,
  args: {
    auto: undefined,
    footer: undefined,
    rows: meta.args.rows.map((row) => ({ ...row, checked: row.root === demoHome })),
  },
};
export const Empty: Story = {
  ...AutoSelected,
  args: { rows: [], auto: undefined, footer: undefined },
};
