import type { Meta, StoryObj } from '@storybook/react-vite';
import { InvitePage } from '../../../../packages/client/sharing/invite-page';
import { PeopleStage } from '../../fixtures/people';

const meta = {
  title: 'Pages/InvitePage',
  component: InvitePage,
  parameters: { layout: 'fullscreen' },
  render: () => (
    <PeopleStage
      answers={{
        'GET invites/:token': {
          network: 'Alex’s network',
          by: { name: 'Alex' },
          role: 'Member',
          shares: [{ name: 'Docs site', kind: 'session', level: 'view' }],
          expiresAt: Date.now() + 1e8,
        },
      }}
    >
      <InvitePage />
    </PeopleStage>
  ),
} satisfies Meta<typeof InvitePage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvas }) => void (await canvas.findByText('Docs site')),
};
