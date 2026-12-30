import type { Meta } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { demoActiveSessionId } from '../../../fixtures/base';
import { messageClock } from '../../../fixtures/messages';
import {
  messagingMcpState,
  openRight,
  orchardThread,
  workHost,
  workMcpState,
} from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Right Messages',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [(page: HTMLElement) => openRight(page, 'Messages')];
const conversations = [
  {
    threadId: 'auth',
    subject: 'Check auth regressions',
    firstLine: 'All 48 redirect tests pass',
    minutes: 11,
    unread: true,
  },
  {
    threadId: 'search',
    subject: 'Try the new search index',
    firstLine: 'Index is half the size now',
    minutes: 26,
    unread: true,
  },
  {
    threadId: 'release',
    subject: 'Release notes',
    firstLine: 'Draft is in docs/release.md',
    minutes: 120,
    unread: false,
  },
  {
    threadId: 'filters',
    subject: 'Confirm search filters',
    firstLine: 'Which filters stay on the phone?',
    minutes: 300,
    unread: false,
  },
].map(({ threadId, subject, firstLine, minutes, unread }) => ({
  ...orchardThread,
  threadId,
  subject,
  firstLine,
  lastAt: new Date(messageClock - minutes * 60_000).toISOString(),
  unreadForYou: unread,
  unreadFor: unread ? ['you'] : [],
}));
const unread = conversations.filter((thread) => thread.unreadForYou);

export const Populated = screenStory('right-messages/populated', {
  host: workHost({
    mcp: {
      ...messagingMcpState,
      threads: conversations,
      quiet: { sessions: {}, threads: {} },
      attention: unread.map((thread) => ({
        id: `message-to-you:you:${thread.threadId}`,
        reason: 'message-to-you',
        handle: 'you',
        sessionId: null,
        threadId: thread.threadId,
        messageId: null,
        at: thread.lastAt,
        senders: [demoActiveSessionId],
      })),
      youUnread: unread.length,
      youUnreadByThread: unread.map((thread) => ({
        participants: thread.participants,
        count: 1,
        urgent: 0,
      })),
    },
  }),
  open,
  settled: '#right-pane .attention-row__open',
});

export const Empty = screenStory('right-messages/empty', {
  host: {
    // No badge for the picked session, as for a plain terminal: the thread is someone else's.
    ...workHost({ mcp: { ...workMcpState, threads: [orchardThread] } }),
    bridge: { mcpInstall: { status: async () => ({ clis: [] }), act: fn() } },
  },
  open,
  settled: '#right-pane .emptystate',
});

export const Loading = screenStory('right-messages/loading', {
  host: workHost({ mcp: { ...messagingMcpState, loading: true } }),
  open,
  settled: '#right-pane .still-water__under',
});

export const Unavailable = screenStory('right-messages/error', {
  host: workHost({
    mcp: { ...messagingMcpState, storeError: 'The message store could not be opened.' },
  }),
  open,
  settled: '#right-pane [role="alert"]',
});
