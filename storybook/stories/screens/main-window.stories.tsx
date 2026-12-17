import type { Meta } from '@storybook/react-vite';
import { waitFor } from 'storybook/test';
import { defaultSidebarUi } from '../../../src/sidebar-state';
import { App } from '../../../webview/app';
import {
  connected,
  demoActiveSessionId,
  demoHome,
  demoSessions,
  stateMessage,
} from '../../fixtures/base';
import { baseHandlers } from '../../host/base-handlers';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Main window',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;

export default meta;

export const Populated = screenStory('main-window/populated', {
  host: {
    on: {
      ready(_, emit) {
        // The sidebar marks the first completion counter it sees as already read.
        const initial = demoSessions.map((session) => ({ ...session, completions: 0 }));
        emit(stateMessage({ sessions: initial }));
        emit(connected());
        emit({
          type: 'window:sidebarInit',
          sidebarUi: { ...defaultSidebarUi(), foldedGroups: [] },
        });
      },
      'term:start'(message, emit) {
        baseHandlers['term:start']?.(message, emit);
        if (message.sessionId === demoActiveSessionId) emit(stateMessage());
      },
    },
  },
  open: [
    async (page) => {
      delete page.dataset.storyTerminalReady;
      await waitFor(
        () => {
          const buffer = window.__terms?.[demoActiveSessionId]?.buffer.active;
          if (buffer?.getLine(2)?.translateToString(true) !== 'README.md') {
            throw new Error('The main window terminal has not rendered the recorded output');
          }
        },
        { timeout: 10_000 },
      );
      page.dataset.storyTerminalReady = 'true';
    },
  ],
  settled: `:scope[data-story-terminal-ready]:has([role="treeitem"][data-path="${demoHome}/README.md"]) .xterm-screen`,
});
