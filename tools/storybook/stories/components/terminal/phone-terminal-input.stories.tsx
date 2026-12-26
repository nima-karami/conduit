import type { Meta, StoryObj } from '@storybook/react-vite';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import { PhoneTerminalInput } from '../../../../../packages/client/terminal/phone-terminal-input';
import { NetworkStage } from '../../../fixtures/dashboard';

const network = createFakeNetwork();

const meta = {
  title: 'Components/Terminal/Phone input',
  component: PhoneTerminalInput,
  parameters: { layout: 'fullscreen' },
  args: {
    sessionId: 'catalogue',
    visible: true,
    needsControl: false,
    enabled: true,
    terminal: () => null,
  },
  decorators: [
    (Story) => (
      <NetworkStage network={network}>
        <div style={{ width: 390 }}>
          <Story />
        </div>
      </NetworkStage>
    ),
  ],
} satisfies Meta<typeof PhoneTerminalInput>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const WithDraft: Story = {
  args: { drafts: new Map([['catalogue', 'Count the harvest again\nand update the catalogue']]) },
};
export const NotConnected: Story = { args: { enabled: false } };
