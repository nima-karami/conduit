import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { EmptyState } from '../../../../packages/client/components/empty-state';
import { ModalLayer } from '../../../../packages/client/components/modal-layer';

const meta = {
  title: 'Primitives/ModalLayer',
  component: ModalLayer,
  parameters: { layout: 'centered' },
  render: function ModalExample(args) {
    const [open, setOpen] = useState(true);
    const dismiss = args.onDismiss
      ? () => {
          setOpen(false);
          args.onDismiss?.();
        }
      : undefined;
    return (
      <>
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          Open workspace dialog
        </button>
        {open && <ModalLayer {...args} onDismiss={dismiss} />}
      </>
    );
  },
  args: {
    onDismiss: fn(),
    children: (
      <div className="modal" role="dialog" aria-modal="true" aria-label="Workspace unavailable">
        <EmptyState
          title="Workspace unavailable"
          hint="Reconnect to open the documentation workspace."
          variant="panel"
        />
      </div>
    ),
  },
} satisfies Meta<typeof ModalLayer>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Dismissible: Story = {};
export const Blocking: Story = { args: { onDismiss: undefined } };
