import type { DesktopStatus } from '@conduit/workspace/contracts/desktop-network';
import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  type DesktopAccount,
  DesktopSignIn,
} from '../../../../../packages/client/sign-in/desktop-sign-in';

const done = async () => ({ ok: true, value: true }) as const;
function account(over: Partial<DesktopStatus>): DesktopAccount {
  const status: DesktopStatus = {
    state: 'signed-out',
    origin: 'https://cloud.example',
    connection: 'offline',
    machine: null,
    registered: false,
    failure: null,
    ...over,
  };
  return { status: () => status, subscribe: () => () => {}, start: done, cancel: done, code: done };
}
const meta = {
  title: 'Components/Sign in/Desktop sign in',
  component: DesktopSignIn,
  decorators: [
    (Story) => (
      <div style={{ width: 262, background: 'var(--panel)' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DesktopSignIn>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignedOut: Story = { args: { account: account({}) } };
export const Waiting: Story = { args: { account: account({ state: 'waiting' }) } };
export const Failed: Story = { args: { account: account({ failure: 'cloud_unreachable' }) } };
