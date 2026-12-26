import type { Meta, StoryObj } from '@storybook/react-vite';
import { Diff } from '../../../../../packages/client/dashboard/library/review';
import { LibraryStage } from '../../../fixtures/library';

const steps = 'Read the plan.\nRead the whole diff.\n';

const meta = {
  title: 'Components/Library/Diff',
  component: Diff,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Edited: Story = {
  render: () => (
    <LibraryStage>
      <Diff
        pair={{
          path: 'shop/AGENTS.md',
          action: 'Edit',
          before: steps,
          after: `${steps}Report it.\n`,
        }}
      />
    </LibraryStage>
  ),
};
export const LineEndings: Story = {
  render: () => (
    <LibraryStage>
      <Diff
        pair={{
          path: 'shop/AGENTS.md',
          action: 'Edit',
          before: steps,
          after: steps.replace('\n', '\r\n'),
        }}
      />
    </LibraryStage>
  ),
};
export const HiddenCharacters: Story = {
  render: () => (
    <LibraryStage>
      <Diff
        pair={{
          path: 'shop/AGENTS.md',
          action: 'Edit',
          before: steps,
          after: steps.replace('whole', '\u202ewhole\u200b'),
        }}
      />
    </LibraryStage>
  ),
};
