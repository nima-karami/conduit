import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { NeedsYouPanel } from '../../../webview/components/needs-you-panel';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoSessions } from '../../fixtures/base';
import { messagesHost } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/NeedsYouPanel',
  component: NeedsYouPanel,
  parameters: { layout: 'fullscreen', host: messagesHost() },
  render: function Example(args) {
    return <NeedsYouPanel {...args} mcp={useConduitMcp()} />;
  },
  args: { sessions: demoSessions, spaceNames: new Map([['compass', 'Compass']]) },
} satisfies Meta<typeof NeedsYouPanel>;
export default meta;
type Story = StoryObj<Partial<Omit<ComponentProps<typeof NeedsYouPanel>, 'mcp'>>>;

export const Populated: Story = {};
export const Empty: Story = { parameters: { host: messagesHost('empty') } };
export const HistoryAvailable: Story = { parameters: { host: messagesHost('ended') } };
