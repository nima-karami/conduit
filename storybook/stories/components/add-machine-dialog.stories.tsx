import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { MachineActionResult } from '../../../src/contracts/machines';
import { AddMachineDialog } from '../../../webview/components/add-machine-dialog';
import { machineView, workshop } from '../../fixtures/settings-machines';

const hostname = machineView(workshop).target;
const meta = {
  component: AddMachineDialog,
  title: 'Components/Links/Add machine dialog',
  parameters: { layout: 'fullscreen' },
  args: {
    hosts: [hostname, 'operator@example.com'],
    onSubmit: fn<() => Promise<MachineActionResult>>(async () => ({
      ok: true as const,
      value: null,
    })),
    onOpenNeedsPerson: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof AddMachineDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const KnownHosts: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole('textbox')).toHaveFocus();
    await expect(page.getByRole('button', { name: /^Connect$/ })).toBeDisabled();
  },
};
export const NoKnownHosts: Story = { args: { hosts: [] } };
export const TypedTarget: Story = {
  args: { hosts: [] },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.paste(hostname);
    await expect(page.getByRole('button', { name: /^Connect$/ })).toBeEnabled();
  },
};

const startConnection: NonNullable<Story['play']> = async ({ canvasElement }) => {
  const page = within(canvasElement.ownerDocument.body);
  await userEvent.click(page.getByRole('button', { name: hostname }));
};

export const Connecting: Story = {
  args: { onSubmit: fn<() => Promise<MachineActionResult>>(() => new Promise(() => {})) },
  play: async (context) => {
    await startConnection(context);
    const page = within(context.canvasElement.ownerDocument.body);
    await waitFor(() => expect(page.getByText(`Connecting to ${hostname}…`)).toBeVisible());
  },
};
export const Unreachable: Story = {
  args: {
    onSubmit: fn<() => Promise<MachineActionResult>>(async () => ({
      ok: false as const,
      error: { code: 'ssh_unreachable' as const, detail: {} },
    })),
  },
  play: async (context) => {
    await startConnection(context);
    const page = within(context.canvasElement.ownerDocument.body);
    await expect(await page.findByRole('button', { name: 'Retry' })).toHaveFocus();
  },
};
export const NeedsPerson: Story = {
  args: {
    onSubmit: fn<() => Promise<MachineActionResult>>(async () => ({
      ok: false as const,
      error: {
        code: 'ssh_needs_person' as const,
        detail: { reason: 'SSH asks for the key passphrase.' },
      },
    })),
  },
  play: async (context) => {
    await startConnection(context);
    const page = within(context.canvasElement.ownerDocument.body);
    await expect(await page.findByRole('button', { name: /terminal/i })).toHaveFocus();
  },
};
export const MutualLinkRefused: Story = {
  args: {
    onSubmit: fn<() => Promise<MachineActionResult>>(async () => ({
      ok: false as const,
      error: { code: 'peer_incompatible' as const, detail: { mutualMachine: workshop.name } },
    })),
  },
  play: async (context) => {
    await startConnection(context);
    const page = within(context.canvasElement.ownerDocument.body);
    await waitFor(() =>
      expect(page.getByText(`Update Conduit on ${workshop.name} to link both ways.`)).toBeVisible(),
    );
  },
};
