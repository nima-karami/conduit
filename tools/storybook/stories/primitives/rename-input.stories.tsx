import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { RenameInput } from '../../../../packages/client/sessions/session-card';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/RenameInput',
  component: RenameInput,
  parameters: { layout: 'centered' },
  render: function RenameExample(args) {
    const [editing, setEditing] = useState(true);
    const [draftName, setDraftName] = useState<string | null>(null);
    const name = draftName ?? args.name;
    return editing ? (
      <RenameInput
        {...args}
        key={args.name}
        name={name}
        onEnd={(draft) => {
          if (draft !== null) setDraftName(draft);
          setEditing(false);
          args.onEnd(draft);
        }}
      />
    ) : (
      <button type="button" className="btn" onClick={() => setEditing(true)}>
        {name}
      </button>
    );
  },
  args: { name: 'Documentation review', label: 'Workspace name', onEnd: fn() },
} satisfies Meta<typeof RenameInput>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Editing: Story = {};
export const LongName: Story = { args: { name: LONG_TEXT } };
