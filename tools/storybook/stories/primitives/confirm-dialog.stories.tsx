import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { ConfirmDialog } from '../../../../packages/client/components/confirm-dialog';
import { LONG_TEXT } from '../../fixtures/base';
import { demoPeople } from '../../fixtures/network';

const meta = {
  title: 'Primitives/ConfirmDialog',
  component: ConfirmDialog,
  parameters: { layout: 'centered' },
  render: function ConfirmExample(args) {
    const [open, setOpen] = useState(true);
    return open ? (
      <ConfirmDialog
        {...args}
        onClose={() => {
          setOpen(false);
          args.onClose();
        }}
      />
    ) : (
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Remove workspace…
      </button>
    );
  },
  args: {
    onClose: fn(),
    state: {
      title: 'Remove workspace?',
      message: 'This removes the workspace from your sidebar.',
      confirmLabel: 'Remove workspace',
      onConfirm: fn(),
      onCancel: fn(),
    },
  },
} satisfies Meta<typeof ConfirmDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Destructive: Story = {
  args: { state: { ...meta.args.state, danger: true, focusCancel: true } },
};
export const ThreeActions: Story = {
  args: { state: { ...meta.args.state, secondaryLabel: 'Archive instead', onSecondary: fn() } },
};
export const WhoWillSeeIt: Story = {
  args: {
    state: {
      ...meta.args.state,
      title: 'Share 2 agents in “shop”?',
      message: 'A rule allowing open session will apply to 2 agents.',
      confirmLabel: 'Share',
      viewers: { space: 'shop', people: demoPeople.slice(0, 2) },
    },
  },
};
export const AgentsStillWorking: Story = {
  args: {
    state: {
      ...meta.args.state,
      title: '2 agents are still working',
      message: 'Move them to Checkout now, or when each finishes?',
      items: [
        { id: 'cart', text: 'Cart page, working for Release' },
        { id: 'docs', text: 'Docs site, working for Release' },
      ],
      confirmLabel: 'Move when finished',
      secondaryLabel: 'Move now',
      onSecondary: fn(),
    },
  },
};
export const LongText: Story = {
  args: { state: { ...meta.args.state, title: LONG_TEXT, message: LONG_TEXT } },
};
