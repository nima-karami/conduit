import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { useNeedsYou } from '../../../../../packages/client/attention/needs-you';
import { NeedsYouList } from '../../../../../packages/client/attention/needs-you-list';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { demoSessions } from '../../../fixtures/base';
import { messagesHost } from '../../../fixtures/messages';

const spaceNames = new Map([['compass', 'Compass']]);

function InItsFrame() {
  const mcp = useConduitMcp();
  const needs = useNeedsYou(mcp);
  const frame = useRef<HTMLDivElement>(null);
  return (
    <div ref={frame} className="needs-dialog" tabIndex={-1}>
      <NeedsYouList
        needs={needs}
        mcp={mcp}
        sessions={demoSessions}
        spaceNames={spaceNames}
        frame={frame}
        onLeave={() => {}}
      />
    </div>
  );
}

const meta = {
  title: 'Components/Messages/NeedsYouList',
  component: NeedsYouList,
  parameters: { layout: 'centered', host: messagesHost() },
} satisfies Meta<typeof NeedsYouList>;
export default meta;
type Story = StoryObj;

export const Populated: Story = { render: () => <InItsFrame /> };
