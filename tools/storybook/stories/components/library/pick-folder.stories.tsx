import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen } from 'storybook/test';
import { PickFolder } from '../../../../../packages/client/dashboard/library/pick-folder';
import { createFakeMachine } from '../../../../../packages/client/folder-browser/folder-calls.fake';
import { LibraryStage } from '../../../fixtures/library';
import { useMachineFolders } from '../../../fixtures/network-store';

const nothing = () => {};

const meta = {
  title: 'Components/Library/PickFolder',
  component: PickFolder,
  parameters: { layout: 'fullscreen' },
  beforeEach: useMachineFolders(createFakeMachine),
} satisfies Meta;
export default meta;
type Story = StoryObj;

const on = (error?: string): Story => ({
  render: () => (
    <LibraryStage error={error}>
      <PickFolder
        machine={{ id: 'Mac', name: 'Mac', form: 'full', mine: true, online: true, agents: [] }}
        choose={() => nothing}
        close={nothing}
      />
    </LibraryStage>
  ),
  play: async () => {
    await expect(await screen.findByRole('listbox')).toBeInTheDocument();
  },
});
export const OnAnotherMachine: Story = on();
export const Refused: Story = on('notes is already in the Library.');
