import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { NewSessionSpace } from '../../../../../packages/client/new-session/new-session-space';
import { demoProjects, LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/NewSessionSpace',
  component: NewSessionSpace,
  parameters: { layout: 'centered' },

  args: { projects: demoProjects, projectId: demoProjects[0].id, onSet: fn(), onNew: fn() },
} satisfies Meta<typeof NewSessionSpace>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Assigned: Story = {};
export const Unassigned: Story = { args: { projectId: null } };
export const PendingLongName: Story = { args: { projectId: null, pendingName: LONG_TEXT } };
export const CreationFailed: Story = {
  args: { projectId: null, pendingName: 'Orchard audit', error: "Couldn't create space" },
};
export const OpenMenu: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Space:/ }));
    const preview = within(canvasElement.ownerDocument.body);
    const menu = await preview.findByRole('menu', { name: 'Space' });
    await waitFor(() => expect(menu).toBeVisible());
  },
};

export const CreateSpace: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /^Space:/ }));
    const preview = within(canvasElement.ownerDocument.body);
    await userEvent.click(await preview.findByRole('menuitem', { name: /New space/ }));
    const input = await preview.findByRole('textbox', { name: 'Space name' });
    await waitFor(() => expect(input).toBeVisible());
  },
};
