import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { ConnectPage } from '../../../../packages/client/pages/connect';
import { ContinuePage } from '../../../../packages/client/pages/continue-as';
import { EntryPage } from '../../../../packages/client/pages/entry-page';
import { SignInPage } from '../../../../packages/client/pages/sign-in';
import { id, withAnswers } from '../../fixtures/entry';

const meta = {
  title: 'Pages/Entry',
  component: EntryPage,
  parameters: { layout: 'fullscreen' },
  args: { title: '' },
} satisfies Meta<typeof EntryPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignIn: Story = { render: () => withAnswers(<SignInPage />) };
export const Continue: Story = { render: () => withAnswers(<ContinuePage id={id} />) };
export const OpenDesktop: Story = {
  render: () => withAnswers(<ContinuePage id={id} />),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole('button', { name: 'Continue as Alex' }));
    await page.findByText('KDRT-7PWN');
  },
};
export const Connect: Story = { render: () => withAnswers(<ConnectPage code="KDRT-7PWN" />) };
export const Expired: Story = {
  render: () => withAnswers(<ConnectPage code="KDRT-7PWN" />, { 'GET join/:code': undefined }),
};
export const WithProblem: Story = {
  args: { title: 'Add Laptop to your network?', error: 'Can’t reach Conduit Cloud.' },
};
