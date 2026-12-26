import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { RolesPage } from '../../../../../../packages/client/dashboard/people/roles';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/RolesPage',
  component: RolesPage,
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => withPeople((here) => <RolesPage here={here} adding={false} onAdded={fn()} />),
};
export const Deleting: Story = {
  ...Default,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'More for Reviewer' }));
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await page.findByRole('menuitem', { name: 'Delete…' }));
    await waitFor(() =>
      expect(page.getByRole('alertdialog', { name: 'Delete Reviewer?' })).toBeVisible(),
    );
  },
};
