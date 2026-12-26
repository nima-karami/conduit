import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Item } from '../../../../../packages/client/dashboard/library/item';
import { LibraryStage, Loaded } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Item',
  component: Item,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Skill: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={async ({ entries }) => entries[0]}>
        {(entry) => <Item entry={entry} startEdit={nothing} open={nothing} erase={nothing} />}
      </Loaded>
    </LibraryStage>
  ),
};
export const Renaming: Story = {
  ...Skill,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'File details' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Rename' }));
    const page = within(canvasElement.ownerDocument.body);
    await waitFor(() => expect(page.getByRole('dialog', { name: /^Rename / })).toBeVisible());
  },
};
