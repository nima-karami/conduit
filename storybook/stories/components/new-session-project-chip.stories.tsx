import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { NewSessionProjectChip } from '../../../webview/components/new-session-project-chip';
import { demoProjects, LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Components/Agents/NewSessionProjectChip',
  component: NewSessionProjectChip,
  parameters: { layout: 'centered' },

  args: { projects: demoProjects, projectId: demoProjects[0].id, onSet: fn(), onNew: fn() },
} satisfies Meta<typeof NewSessionProjectChip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Assigned: Story = {};
export const Unassigned: Story = { args: { projectId: null } };
export const PendingLongName: Story = { args: { projectId: null, pendingName: LONG_TEXT } };
export const CreationFailed: Story = {
  args: { projectId: null, pendingName: 'Orchard audit', error: true },
};
export const OpenMenu: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /^Space:/ }));
  },
};
