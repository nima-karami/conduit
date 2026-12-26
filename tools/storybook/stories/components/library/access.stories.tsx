import type { Meta, StoryObj } from '@storybook/react-vite';
import { Access } from '../../../../../packages/client/dashboard/library/access';
import { LibraryStage } from '../../../fixtures/library';

const meta = {
  title: 'Components/Library/Access',
  component: Access,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Skill: Story = {
  render: () => (
    <LibraryStage>
      <Access path="skills/code-review/SKILL.md" />
    </LibraryStage>
  ),
};
export const OnlyMe: Story = {
  render: () => (
    <LibraryStage>
      <Access path="AGENTS.md" />
    </LibraryStage>
  ),
};
