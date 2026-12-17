import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { openProjectCommand, projectCanvasHost } from '../../fixtures/screens-project';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Canvas',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

function openCanvas(page: HTMLElement) {
  return openProjectCommand(page, 'Open architecture canvas');
}

export const Populated = screenStory('canvas/populated', {
  host: projectCanvasHost('populated'),
  open: [openCanvas],
  settled: '.arch .react-flow__node[data-id="import"]',
});

export const Empty = screenStory('canvas/empty', {
  host: projectCanvasHost('empty'),
  open: [openCanvas],
  settled: '.arch .archlod[aria-label^="0 / "]',
});

export const ProposalWaiting = screenStory('canvas/proposal-waiting', {
  host: projectCanvasHost('proposal-waiting'),
  open: [openCanvas],
  settled: '.arch .proposal[aria-label="Agent architecture proposal"]',
});
