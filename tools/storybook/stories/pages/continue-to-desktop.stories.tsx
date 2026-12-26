import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContinuePage } from '../../../../packages/client/pages/continue-as';
import { id, withAnswers } from '../../fixtures/entry';

const meta = {
  title: 'Pages/ContinueToDesktop',
  component: ContinuePage,
  parameters: { layout: 'fullscreen' },
  args: { id },
  render: (args) => withAnswers(<ContinuePage {...args} />),
} satisfies Meta<typeof ContinuePage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Expired: Story = {
  render: (args) => withAnswers(<ContinuePage {...args} />, { 'GET desktop/:id': undefined }),
};
