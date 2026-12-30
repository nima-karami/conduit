import type { AttentionEntry } from '@conduit/workspace/attention';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { userEvent } from 'storybook/test';
import { useNeedsYou } from '../../../../../packages/client/attention/needs-you';
import { NeedsYouList } from '../../../../../packages/client/attention/needs-you-list';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
  PEOPLE,
} from '../../../../../packages/client/dashboard/network.fake';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { pushToast, readErrorNews } from '../../../../../packages/client/overlays/toast-store';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { demoSessions } from '../../../fixtures/base';
import { endedRequest, messageClock, messagesHost } from '../../../fixtures/messages';
import { orchardRequest, orchardThread } from '../../../fixtures/screens-work';

const spaceNames = new Map([['compass', 'Compass']]);

const remote = MACHINES.workstation;
const buildBench = qualify(remote, 'nightly');
const payment = qualify(remote, 'payment');
const timeAgo = (minutes: number) => messageClock - minutes * 60_000;
const network = createFakeNetwork({
  directory: {
    ...demoDirectory,
    machines: demoDirectory.machines.map((machine) =>
      machine.id === remote ? { ...machine, name: 'Build bench' } : machine,
    ),
  },
});
const fixtureSessions = [
  demoSessions[0],
  { ...demoSessions[0], id: buildBench, name: 'Nightly build', lastActiveAt: timeAgo(12) },
  {
    ...demoSessions[0],
    id: 'release',
    name: 'Release notes',
    lastActiveAt: timeAgo(2),
    completions: 1,
    episode: 1,
  },
  {
    ...demoSessions[0],
    id: payment,
    name: 'Payment tests',
    lastActiveAt: timeAgo(9),
    completions: 1,
    episode: 1,
  },
  {
    ...demoSessions[0],
    id: 'prune',
    name: 'Prune old previews',
    lastActiveAt: timeAgo(180),
    completions: 1,
    seenCompletions: 1,
  },
];
const status: AttentionEntry = {
  key: buildBench,
  kind: 'session',
  sessionId: buildBench,
  threadId: null,
  reason: null,
  handle: null,
  detail: 'Stopped at a password prompt',
};

function InItsFrame({
  news = [],
  social = false,
  read = false,
}: {
  news?: AttentionEntry[];
  social?: boolean;
  read?: boolean;
}) {
  const mcp = useConduitMcp();
  const needs = useNeedsYou(mcp);
  const frame = useRef<HTMLDivElement>(null);
  return (
    <NetworkStoreContext value={network.store}>
      <div ref={frame} className="needs-dialog" tabIndex={-1}>
        <NeedsYouList
          needs={needs}
          mcp={mcp}
          sessions={
            !social
              ? demoSessions
              : read
                ? fixtureSessions.map((session) =>
                    session.completions
                      ? { ...session, seenCompletions: session.completions }
                      : session,
                  )
                : fixtureSessions
          }
          agentAttention={social ? [status, ...news] : news}
          accessRequests={
            social
              ? [
                  {
                    id: PEOPLE.jo,
                    from: PEOPLE.sam,
                    level: 'control',
                    at: timeAgo(60),
                    on: { kind: 'session', machine: MACHINES.laptop, session: 'checkout' },
                  },
                ]
              : undefined
          }
          spaceNames={spaceNames}
          frame={frame}
          onLeave={() => {}}
        />
      </div>
    </NetworkStoreContext>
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

const threads = [
  {
    ...orchardThread,
    threadId: 'auth',
    subject: 'Check auth regressions',
    firstLine: 'All 48 redirect tests pass',
    lastAt: new Date(timeAgo(11)).toISOString(),
  },
  {
    ...orchardThread,
    threadId: 'search',
    subject: 'Try the new search index',
    firstLine: 'Index is half the size now',
    lastAt: new Date(timeAgo(26)).toISOString(),
  },
];
const news: AttentionEntry[] = [
  {
    key: 'release',
    kind: 'session',
    sessionId: 'release',
    threadId: null,
    reason: null,
    handle: null,
    finished: true,
    news: true,
    agentStatus: { name: 'Release notes', text: 'Finished' },
  },
  {
    key: payment,
    kind: 'session',
    sessionId: payment,
    threadId: null,
    reason: null,
    handle: null,
    finished: true,
    news: true,
    agentStatus: { name: 'Payment tests', text: 'Finished' },
  },
  ...threads.map(
    ({ threadId }): AttentionEntry => ({
      key: `message-to-you:you:${threadId}`,
      kind: 'message',
      sessionId: null,
      threadId,
      reason: 'message-to-you',
      handle: 'orchard-1',
      news: true,
    }),
  ),
];

function bellHost(read: boolean) {
  const host = messagesHost();
  return {
    ...host,
    messages:
      host.messages?.map((message) =>
        message.type === 'mcp:state'
          ? {
              ...message,
              state: {
                ...message.state,
                quiet: { sessions: {}, threads: {} },
                threads: threads.map((thread) => ({ ...thread, unreadForYou: !read })),
                requests: {
                  open: [
                    {
                      ...orchardRequest,
                      waitingUntil: new Date(messageClock + 272_000).toISOString(),
                    },
                  ],
                  ended: [
                    {
                      ...endedRequest,
                      session: payment,
                      remote: { machineName: 'Build bench' },
                      title: 'Install the build tools?',
                      state: 'answered',
                      answer: {
                        outcome: 'allowed',
                        answeredBy: { kind: 'you', windowId: null },
                        at: new Date(timeAgo(60)).toISOString(),
                      },
                      endedAt: new Date(timeAgo(60)).toISOString(),
                      withdrawnBy: null,
                      withdrawReason: null,
                    },
                  ],
                },
                attention: read
                  ? []
                  : threads.map((thread) => ({
                      id: `message-to-you:you:${thread.threadId}`,
                      reason: 'message-to-you' as const,
                      handle: 'you',
                      sessionId: null,
                      threadId: thread.threadId,
                      messageId: null,
                      at: thread.lastAt,
                    })),
              },
            }
          : message,
      ) ?? [],
  };
}

export const WithNews: Story = {
  parameters: { host: bellHost(false) },
  render: () => <InItsFrame news={news} social />,
  play: async () => {
    pushToast({ message: 'Upload failed', code: 'report.pdf', variant: 'error' });
  },
};
export const WithHistory: Story = {
  ...WithNews,
  play: async ({ canvas }) => {
    pushToast({ message: 'Upload failed', code: 'report.pdf', variant: 'error' });
    await userEvent.click(canvas.getByRole('button', { name: 'History' }));
    canvas.getByRole('button', { name: 'History' }).blur();
  },
};
export const NeedsOnly: Story = {
  parameters: { host: bellHost(true) },
  render: () => <InItsFrame social read />,
};
export const AfterReading: Story = {
  ...WithHistory,
  ...NeedsOnly,
  play: async ({ canvas }) => {
    const error = pushToast({ message: 'Upload failed', code: 'report.pdf', variant: 'error' });
    readErrorNews([error]);
    await userEvent.click(canvas.getByRole('button', { name: 'History' }));
    canvas.getByRole('button', { name: 'History' }).blur();
  },
};
