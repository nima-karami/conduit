import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent } from 'storybook/test';
import { Access } from '../../../../../packages/client/dashboard/library/access';
import { LibraryStage, Loaded } from '../../../fixtures/library';

const meta = {
  title: 'Components/Library/AccessEditor',
  component: Access,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Skill: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={async ({ collections }) => collections[0]}>
        {(collection) => <Access path={collection.paths[0]} />}
      </Loaded>
    </LibraryStage>
  ),
  play: async ({ canvas }) => {
    const [edit] = await canvas.findAllByRole('button', { name: /^Edit .*access$/ });
    await userEvent.click(edit);
  },
};
