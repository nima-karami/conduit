import type { Meta } from '@storybook/react-vite';
import { fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { defaultSidebarUi } from '../../../../../packages/workspace/sidebar-state';
import type { Session } from '../../../../../packages/workspace/types';
import {
  connected,
  demoActiveSessionId,
  demoHome,
  demoSessions,
  stateMessage,
} from '../../../fixtures/base';
import { baseHandlers } from '../../../host/base-handlers';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Main window',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;

export default meta;

const populatedSessions: Session[] = demoSessions.map((session) =>
  session.id === demoActiveSessionId
    ? {
        ...session,
        repos: [{ root: demoHome, folder: demoHome, name: '.', tag: 'home' }],
        repoGit: { [demoHome]: { kind: 'branch', branch: 'main' } },
      }
    : session,
);

export const Populated = screenStory('main-window/populated', {
  host: {
    on: {
      ready(_, emit) {
        // The sidebar marks the first completion counter it sees as already read.
        const initial = populatedSessions.map((session) => ({ ...session, completions: 0 }));
        emit(stateMessage({ sessions: initial }));
        emit(connected());
        emit({
          type: 'window:sidebarInit',
          sidebarUi: { ...defaultSidebarUi(), foldedGroups: [] },
        });
      },
      'term:start'(message, emit) {
        baseHandlers['term:start']?.(message, emit);
        if (message.sessionId === demoActiveSessionId)
          emit(stateMessage({ sessions: populatedSessions }));
      },
    },
  },
  open: [
    async (page) => {
      // A phone shows the Agents list first; the terminal is behind the agent's row.
      if (matchMedia('(max-width: 599px)').matches)
        await userEvent.click(
          await within(page).findByRole('button', { name: 'Go to Fix login redirect' }),
        );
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

export const NoAgents = screenStory('main-window/no-agents', {
  host: {
    on: {
      ready(_, emit) {
        emit(stateMessage({ agents: [], sessions: [], projects: [], repos: [] }));
        emit(connected());
      },
    },
  },
  settled: '.center-empty--card .btn--primary',
});

export const ServerTrouble = screenStory('main-window/server-trouble', {
  host: {
    on: {
      ready(_, emit) {
        emit(stateMessage());
        emit({
          type: 'server:state',
          state: { state: 'unavailable', reason: 'exhausted', logPath: '/demo/logs/conduit.log' },
        });
      },
    },
  },
  settled: '.server-banner .server-banner__path',
});

export const SplitPanes = screenStory('main-window/split-panes', {
  host: {
    on: {
      ready(_, emit) {
        emit(stateMessage());
        emit(connected());
      },
    },
  },
  open: [
    async (page) => {
      const ui = within(page);
      // Below 1024px the sidebar is a drawer.
      if (matchMedia('(min-width: 600px) and (max-width: 1023px)').matches)
        await userEvent.click(await ui.findByRole('button', { name: 'Agents pane' }));
      const peer = await ui.findByRole('treeitem', { name: /Confirm search filters/ });
      await fireEvent.contextMenu(peer);
      await userEvent.click(await ui.findByRole('menuitem', { name: 'Open in split pane' }));
      await waitFor(
        () => {
          if (
            !window.__terms?.['filter-design']?.buffer.active
              .getLine(2)
              ?.translateToString(true)
              .includes('README.md')
          ) {
            throw new Error('The second terminal has not rendered its output');
          }
        },
        { timeout: 10_000 },
      );
    },
  ],
  settled: '.termhost:has(.termhost__close) .xterm-screen',
});
