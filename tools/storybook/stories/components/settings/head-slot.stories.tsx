import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, within } from 'storybook/test';
import {
  InSettingsHead,
  SettingsHeadSlot,
} from '../../../../../packages/client/settings/head-slot';

const meta = {
  title: 'Components/Settings/HeadSlot',
  component: InSettingsHead,
  args: {
    children: (
      <button type="button" className="btn">
        Sign out
      </button>
    ),
  },
  render: function Head(args) {
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    return (
      <SettingsHeadSlot value={slot}>
        <header ref={setSlot} style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <h1 className="settings-page__title">Account</h1>
        </header>
        <main>
          <InSettingsHead {...args} />
        </main>
      </SettingsHeadSlot>
    );
  },
} satisfies Meta<typeof InSettingsHead>;
export default meta;
type Story = StoryObj<typeof meta>;

export const BesideTheTitle: Story = {
  play: async ({ canvasElement }) => {
    const head = within(canvasElement).getByRole('banner');
    await expect(await within(head).findByRole('button', { name: 'Sign out' })).toBeVisible();
  },
};
