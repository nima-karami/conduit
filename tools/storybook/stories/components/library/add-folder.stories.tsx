import type { Meta, StoryObj } from '@storybook/react-vite';
import { AddFolder } from '../../../../../packages/client/dashboard/library/add-folder';
import { LibraryStage, Loaded } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/AddFolder',
  component: AddFolder,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Found: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={async ({ machine }) => machine?.folder({ network: 'n' })}>
        {(preview, { machines: [on] }) =>
          preview && <AddFolder preview={preview} on={on} open={nothing} close={nothing} />
        }
      </Loaded>
    </LibraryStage>
  ),
};
