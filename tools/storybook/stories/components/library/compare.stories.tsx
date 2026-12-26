import type { Meta, StoryObj } from '@storybook/react-vite';
import { Compare } from '../../../../../packages/client/dashboard/library/history';
import { LibraryStage } from '../../../fixtures/library';
import { createLibraryDemo } from '../../screens/dashboard/library-demo';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Compare',
  component: Compare,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const OneVersion: Story = {
  render: () => (
    <LibraryStage board="NT5_11">
      <Compare left={14} right={15} title="code-review" update={nothing} erase={nothing} />
    </LibraryStage>
  ),
};

const { machine } = createLibraryDemo('NT5_01').bridge;

export const HeldHook: Story = {
  render: () => (
    <LibraryStage>
      <Compare machine="Studio Mac" calls={machine} prefix="shop" path=".husky/pre-commit" />
    </LibraryStage>
  ),
};
