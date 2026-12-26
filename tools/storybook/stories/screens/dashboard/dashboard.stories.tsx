import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { createFakeNetwork, MACHINES } from '../../../../../packages/client/dashboard/network.fake';
import { demoNetworkStore } from '../../../fixtures/network';
import { sideHost } from '../../../fixtures/screens-side';
import {
  openNeedsYou,
  orchardRequest,
  workHost,
  workMcpState,
} from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Dashboard',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const SignedIn = {
  ...screenStory('dashboard/signed-in', { host: sideHost(), settled: '.dash:not([hidden])' }),
  args: { network: demoNetworkStore() },
};

/** The agents of a network; those of this computer never arrive. */
export const Agents = {
  ...screenStory('dashboard/agents', { host: sideHost(), settled: '.dash [role="treeitem"]' }),
  args: { network: createFakeNetwork({ thisMachine: MACHINES.laptop }).store },
};

export const NeedsYou = {
  ...screenStory('dashboard/needs-you', {
    host: workHost({
      mcp: { ...workMcpState, requests: { ...workMcpState.requests, open: [orchardRequest] } },
    }),
    open: [openNeedsYou],
    settled: '.needs-row',
  }),
  args: { network: demoNetworkStore() },
};

export const EditorSignedIn = {
  ...screenStory('dashboard/editor-signed-in', {
    host: workHost({ mcp: workMcpState }),
    // A phone has no view switch, and with no agent to open it shows the Dashboard.
    settled: '.view-switch [aria-pressed="true"][aria-label="Editor"], .dash[data-size="phone"]',
  }),
  args: { network: demoNetworkStore('editor') },
};
