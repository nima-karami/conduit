import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SessionBar } from '../../../../../packages/client/sessions/session-bar';
import { SessionControl } from '../../../../../packages/client/sessions/session-control';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { terminalControl } from '../../../../../packages/client/terminal/terminal-control';
import { demoSessions } from '../../../fixtures/base';
import { demoNetworkStore, demoPeople } from '../../../fixtures/network';

const store = demoNetworkStore();
const me = store.directory()?.me;
const other = demoPeople.find(({ id }) => id !== me);
if (!other) throw Error('The fixture needs a second person');

const meta = {
  title: 'Components/Agents/SessionControl',
  component: SessionControl,
  parameters: { layout: 'fullscreen' },
  args: { sessionId: demoSessions[0].id, onTaken: fn() },
  beforeEach({ args }) {
    terminalControl.receive(args.sessionId, { t: 'control', person: other.id, you: false });
    return () => terminalControl.receive(args.sessionId, { t: 'ended', code: null });
  },
  render: (args) => (
    <NetworkStoreContext value={store}>
      <SessionBar
        sessionId={args.sessionId}
        name={demoSessions[0].name}
        visible
        control={<SessionControl {...args} />}
        onSessionMenu={fn()}
        onPermissions={fn()}
        onOpen={fn()}
        onScheduleMenu={fn()}
      />
    </NetworkStoreContext>
  ),
} satisfies Meta<typeof SessionControl>;
export default meta;

export const SomeoneTypesToMyAgent: StoryObj<typeof meta> = {};
