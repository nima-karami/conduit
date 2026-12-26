import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { ProjectPicker } from '../../../../../packages/client/navigation/project-picker';
import { demoProjects, demoSessions, LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Agents/ProjectPicker',
  component: ProjectPicker,
  parameters: { layout: 'fullscreen' },

  args: {
    session: demoSessions[0],
    projects: demoProjects,
    at: { x: 400, y: 240 },
    onClose: fn(),
    onMoveSession: fn(),
  },
} satisfies Meta<typeof ProjectPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AvailableSpaces: Story = {};
export const NoSpaces: Story = { args: { projects: [] } };
export const FilteredToNothing: Story = {
  play: async ({ canvasElement }) => {
    const preview = within(canvasElement.ownerDocument.body);
    const filter = await preview.findByRole('combobox', { name: 'Filter spaces' });
    await userEvent.type(filter, 'warehouse-reconciliation');
    const empty = await preview.findByText('No spaces match');
    await waitFor(() => expect(empty).toBeVisible());
  },
};
export const LongSpaceName: Story = {
  args: { projects: [{ ...demoProjects[0], name: LONG_TEXT }] },
};
