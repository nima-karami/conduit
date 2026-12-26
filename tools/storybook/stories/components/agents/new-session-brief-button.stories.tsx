import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { NewSessionBriefButton } from '../../../../../packages/client/new-session/new-session-brief-button';
import { NewSessionRoleBrief } from '../../../../../packages/client/new-session/new-session-role-brief';
import {
  initialBriefState,
  reduceBrief,
} from '../../../../../packages/client/new-session/role-brief-state';

const state = reduceBrief(initialBriefState(), {
  type: 'agentPreviewed',
  supported: true,
  has: true,
  firstLine: 'You review pull requests.',
});
const meta = {
  title: 'Components/Agents/NewSessionBriefButton',
  component: NewSessionBriefButton,
  parameters: { layout: 'centered' },
  args: {
    changed: false,
    children: <NewSessionRoleBrief state={state} dispatch={fn()} onBrowse={fn()} />,
  },
} satisfies Meta<typeof NewSessionBriefButton>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Changed: Story = { args: { changed: true } };
export const Open: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Role brief' }));
    const panel = await within(canvasElement.ownerDocument.body).findByRole('dialog', {
      name: 'Role brief',
    });
    await waitFor(() => expect(panel).toBeVisible());
  },
};
