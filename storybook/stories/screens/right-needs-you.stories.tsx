import type { Meta } from '@storybook/react-vite';
import { within } from 'storybook/test';
import { App } from '../../../webview/app';
import { openRight, orchardRequest, workHost, workMcpState } from '../../fixtures/screens-work';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Right Needs you',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [(page: HTMLElement) => openRight(page, 'Needs you')];

export const Populated = screenStory('right-needs-you/populated', {
  host: workHost({
    mcp: { ...workMcpState, requests: { ...workMcpState.requests, open: [orchardRequest] } },
  }),
  open,
  settled: '#right-pane .needs-row',
});

export const Empty = screenStory('right-needs-you/empty', {
  host: workHost({ mcp: workMcpState }),
  open,
  settled: '#right-pane .needs-empty',
});

export const Loading = screenStory('right-needs-you/loading', {
  host: workHost(),
  open,
  settled: '#right-pane .needs-skeleton',
});

export const Unavailable = screenStory('right-needs-you/error', {
  host: workHost({ mcp: workMcpState, on: { 'mcp:ownerPermissions:get'() {} } }),
  open: [
    ...open,
    async (page) => {
      await within(page).findByText(/Could not load permission requests/, {}, { timeout: 13_000 });
    },
  ],
  settled: '#right-pane .needs-panel [role="alert"]',
});
