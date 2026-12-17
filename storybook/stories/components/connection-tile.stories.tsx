import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConnectionTile } from '../../../webview/components/links-panel';
import { guestConnection, machineConnection } from '../../fixtures/links';

const meta = {
  component: ConnectionTile,
  title: 'Components/Links/Connection tile',
  args: { kind: 'machine', name: machineConnection.name },
} satisfies Meta<typeof ConnectionTile>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Machine: Story = {};
export const Person: Story = { args: { kind: 'person', name: guestConnection.name } };
export const Invite: Story = { args: { kind: 'invite', name: 'Guest invite' } };
