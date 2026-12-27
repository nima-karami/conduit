import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import { NeedsYou, useNeedsYou } from '../../../../../packages/client/attention/needs-you';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { demoSessions } from '../../../fixtures/base';
import { messagesHost } from '../../../fixtures/messages';

const spaceNames = new Map([['compass', 'Compass']]);

function Example({ startOpen }: { startOpen: boolean }) {
  const mcp = useConduitMcp();
  const needs = useNeedsYou(mcp);
  const [open, setOpen] = useState(startOpen);
  return (
    <NeedsYou
      needs={needs}
      mcp={mcp}
      sessions={demoSessions}
      spaceNames={spaceNames}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

const meta = {
  title: 'Components/Messages/NeedsYou',
  component: NeedsYou,
  parameters: { layout: 'centered', host: messagesHost() },
} satisfies Meta<typeof NeedsYou>;
export default meta;
type Story = StoryObj;

export const Populated: Story = {
  render: () => <Example startOpen />,
  // Its code comes when it first opens; a capture before that shows an empty frame.
  play: async () => {
    await waitFor(() => expect(document.querySelector('.needs-panel')).not.toBeNull());
  },
};
export const Bell: Story = { render: () => <Example startOpen={false} /> };
export const Empty: Story = {
  ...Populated,
  parameters: { host: messagesHost('empty') },
};
export const MaybeNotDelivered: Story = {
  ...Populated,
  parameters: { host: messagesHost('maybe-not-delivered') },
};
export const HistoryAvailable: Story = {
  ...Populated,
  parameters: { host: messagesHost('ended') },
};
