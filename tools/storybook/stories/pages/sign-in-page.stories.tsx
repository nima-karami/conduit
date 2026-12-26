import type { Meta, StoryObj } from '@storybook/react-vite';
import { SignInPage } from '../../../../packages/client/pages/sign-in';
import { withAnswers } from '../../fixtures/entry';

const meta = {
  title: 'Pages/SignInPage',
  component: SignInPage,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SignInPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: () => withAnswers(<SignInPage />) };
