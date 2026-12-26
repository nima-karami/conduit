import type { Meta, StoryObj } from '@storybook/react-vite';
import { Editor } from '../../../../../packages/client/dashboard/library/add-folder';
import { LibraryStage, Loaded } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Editor',
  component: Editor,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const NewFile: Story = {
  render: () => (
    <LibraryStage>
      <Editor open={nothing} close={nothing} />
    </LibraryStage>
  ),
};
export const Upload: Story = {
  render: () => (
    <LibraryStage>
      <Editor upload open={nothing} close={nothing} />
    </LibraryStage>
  ),
};
export const Edit: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={async ({ entries }) => entries[0]}>
        {(entry) => (
          <Editor entry={entry} initial="Review every change." open={nothing} close={nothing} />
        )}
      </Loaded>
    </LibraryStage>
  ),
};
export const Refused: Story = {
  render: () => (
    <LibraryStage error="This file already exists.">
      <Editor open={nothing} close={nothing} />
    </LibraryStage>
  ),
};
