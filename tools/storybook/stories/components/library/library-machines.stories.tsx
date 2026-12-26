import type { Meta, StoryObj } from '@storybook/react-vite';
import { screen, userEvent } from 'storybook/test';
import { Machines } from '../../../../../packages/client/dashboard/library/machines';
import { LibraryStage } from '../../../fixtures/library';
import { createLibraryDemo } from '../../screens/dashboard/library-demo';

const meta = {
  title: 'Components/Library/Machines',
  component: Machines,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Applied: Story = {
  render: () => (
    <LibraryStage>
      <Machines />
    </LibraryStage>
  ),
};

const mac = { id: 'Mac', name: 'Mac', form: 'full', mine: true, online: true, agents: [] } as const;
export const PreviewOnAnotherMachine: Story = {
  render: () => (
    <LibraryStage
      machines={[
        {
          id: mac.id,
          browse: mac,
          calls: {
            ...createLibraryDemo('NT5_07').bridge.machine,
            preview: async () => ({
              token: 'demo',
              files: [
                {
                  path: 'CLAUDE.md',
                  harness: 'claude',
                  before: 'Review only when I ask.',
                  after: 'Review every change before merging.',
                },
              ],
              conflicts: [],
              interrupted: [],
            }),
          },
        },
      ]}
    >
      <Machines />
    </LibraryStage>
  ),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('switch', { name: 'Sync Mac' }));
    await screen.findByRole('dialog', { name: 'Preview on Mac' });
  },
};
