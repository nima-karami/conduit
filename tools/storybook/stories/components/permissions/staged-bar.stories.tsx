import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { StagedBar } from '../../../../../packages/client/permissions/staged-bar';

const meta = {
  component: StagedBar,
  title: 'Components/Permissions/Staged bar',
  args: {
    count: 4,
    disabled: false,
    onDiscard: fn(),
    onReview: fn(),
  },
} satisfies Meta<typeof StagedBar>;
export default meta;

export const Draft: StoryObj<typeof meta> = {};
export const Waiting: StoryObj<typeof meta> = { args: { disabled: true } };
