import type { Meta } from '@storybook/react-vite';
import { within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import {
  openNeedsYou,
  orchardRequest,
  workHost,
  workMcpState,
} from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Needs you',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openNeedsYou];

export const Populated = screenStory('right-needs-you/populated', {
  host: workHost({
    mcp: { ...workMcpState, requests: { ...workMcpState.requests, open: [orchardRequest] } },
  }),
  open,
  settled: '.needs-row',
});

export const Empty = screenStory('right-needs-you/empty', {
  host: workHost({ mcp: workMcpState }),
  open,
  settled: '.needs-empty',
});

export const Loading = screenStory('right-needs-you/loading', {
  host: workHost(),
  open,
  settled: '.still-water__under',
});

export const Unavailable = screenStory('right-needs-you/error', {
  host: workHost({ mcp: workMcpState, on: { 'mcp:ownerPermissions:get'() {} } }),
  open: [
    ...open,
    async (page) => {
      await within(page.ownerDocument.body).findByText(
        /Could not load permission requests/,
        {},
        { timeout: 13_000 },
      );
    },
  ],
  settled: '.needs-dialog [role="alert"]',
});
