import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { RequestMotion } from '../../../../../packages/client/permissions/request-motion';

const meta = {
  title: 'Components/Permissions/RequestMotion',
  component: RequestMotion,
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

function Request() {
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState('');
  return (
    <div ref={body} className="permissions-request-body">
      <RequestMotion body={body} open={open} />
      <button
        type="button"
        className="btn"
        aria-expanded={open === 'deny'}
        onClick={() => setOpen((was) => (was ? '' : 'deny'))}
      >
        Deny
      </button>
      {open && (
        <div className="permissions-request-body__panel">
          <p>Deny this once</p>
          <p>Deny it always</p>
        </div>
      )}
    </div>
  );
}

export const Default: Story = { render: () => <Request /> };
