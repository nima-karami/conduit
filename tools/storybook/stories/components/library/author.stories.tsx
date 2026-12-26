import type { Meta, StoryObj } from '@storybook/react-vite';
import { Author } from '../../../../../packages/client/dashboard/library/common';
import { LibraryStage, Loaded } from '../../../fixtures/library';

const meta = {
  title: 'Components/Library/Author',
  component: Author,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Person: Story = {
  render: () => (
    <LibraryStage>
      <Author actor={{ kind: 'person', id: 's' }} />
    </LibraryStage>
  ),
};
export const Folder: Story = {
  render: () => (
    <LibraryStage>
      <Author actor={{ kind: 'folder', machine: 'Workstation', person: 'a' }} />
    </LibraryStage>
  ),
};
export const Agent: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={async ({ api }) => (await api.change('review')).author}>
        {(actor) => <Author actor={actor} />}
      </Loaded>
    </LibraryStage>
  ),
};
