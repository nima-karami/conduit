import type { Meta } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { App } from '../../../webview/app';
import { openRight, orchardThread, workHost, workMcpState } from '../../fixtures/screens-work';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Right Messages',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [(page: HTMLElement) => openRight(page, 'Messages')];

export const Populated = screenStory('right-messages/populated', {
  host: workHost({
    mcp: {
      ...workMcpState,
      threads: [orchardThread],
      youUnread: 1,
      youUnreadByThread: [{ participants: orchardThread.participants, count: 1 }],
    },
  }),
  open,
  settled: '#right-pane .mcpmsg-row',
});

export const Empty = screenStory('right-messages/empty', {
  host: {
    ...workHost({ mcp: workMcpState }),
    bridge: { mcpInstall: { status: async () => ({ clis: [] }), act: fn() } },
  },
  open,
  settled: '#right-pane .emptystate',
});

export const Loading = screenStory('right-messages/loading', {
  host: workHost({ mcp: { ...workMcpState, loading: true } }),
  open,
  settled: '#right-pane .mcpmsg-skeleton',
});

export const Unavailable = screenStory('right-messages/error', {
  host: workHost({
    mcp: { ...workMcpState, storeError: 'The message store could not be opened.' },
  }),
  open,
  settled: '#right-pane [role="alert"]',
});
