import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { expect, screen, waitFor } from 'storybook/test';
import { AddMachine } from '../../../../../packages/client/dashboard/machines/add-machine';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const machines = { view: 'dashboard', section: 'machines' } as const;
const [laptop] = demoDirectory.machines;
const joined = { ...laptop, id: '00000000-0000-4000-8000-000000000050', name: 'Tower' };

/** The new machine joins once the dialog is open. */
function Joining() {
  const [network] = useState(() => createFakeNetwork());
  useEffect(() => {
    const seen = new MutationObserver(() => {
      if (!document.querySelector('.add-machine')) return;
      seen.disconnect();
      network.set({ ...demoDirectory, machines: [...demoDirectory.machines, joined] });
    });
    seen.observe(document.body, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, [network]);
  return <DashboardStage network={network} at={machines} />;
}

const meta = {
  title: 'Components/Dashboard/AddMachine',
  component: AddMachine,
  parameters: { layout: 'fullscreen' },
  beforeEach: useMachineCalls(createFakeMachineCalls),
  render: () => <DashboardStage network={createFakeNetwork()} at={machines} />,
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Add a machine' }));
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Add a machine' })).toBeVisible(),
    );
  },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Waiting: Story = {};
export const Windows: Story = {
  play: async (context) => {
    await meta.play(context);
    await context.userEvent.click(screen.getByRole('radio', { name: 'Windows' }));
    await expect(screen.getByText(/install\.ps1/)).toBeVisible();
  },
};
export const Joined: Story = {
  render: () => <Joining />,
  play: async (context) => {
    await meta.play(context);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open' })).toBeVisible(), {
      timeout: 15_000,
    });
  },
};
