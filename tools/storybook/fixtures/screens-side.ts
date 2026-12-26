import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { defaultSidebarUi } from '../../../packages/workspace/sidebar-state';
import type { StoryHandlers, StoryHostSpec } from '../host/story-host';
import { connected, demoHome, type StateMessage, stateMessage } from './base';

export const demoMachine = {
  machine: 'Build bench',
  machine_id: '00000000-0000-4000-8000-0000000000b1',
};

export function sideHost({
  state,
  sidebarUi,
  on,
}: {
  state?: (base: StateMessage) => StateMessage;
  sidebarUi?: ReturnType<typeof defaultSidebarUi>;
  on?: StoryHandlers;
} = {}): StoryHostSpec {
  return {
    on: {
      ready(_, emit) {
        const base = stateMessage();
        emit(state ? state(base) : base);
        if (sidebarUi) emit({ type: 'window:sidebarInit', sidebarUi });
        emit(connected());
      },
      ...on,
    },
  };
}

/** `loaded` is a row of the panel: its search button toggles, so a click during hydration can be undone by a re-render. */
export function filterSidebar(button: string, label: string, loaded: string) {
  return async (page: HTMLElement) => {
    const ui = within(page);
    await waitFor(() => expect(page.querySelector(loaded)).not.toBeNull());
    const toggle = await ui.findByRole('button', { name: button });
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
    await userEvent.type(await ui.findByRole('textbox', { name: label }), 'zz-no-matches');
  };
}

export function newSessionHost(outcome: 'ready' | 'missing' | 'refused') {
  return sideHost({
    on: {
      'launchers:rescan'() {},
      'brief:agentPreview'({ requestId }, emit) {
        emit({ type: 'brief:agentPreviewed', requestId, supported: false, has: false });
      },
      'folder:probe'({ paths, requestId }, emit) {
        emit({
          type: 'folder:probeResult',
          requestId,
          results: paths.map((path) => ({ path, exists: outcome !== 'missing' })),
        });
      },
      'launch:preview'({ requestId }, emit) {
        emit({
          type: 'launch:previewResult',
          requestId,
          skippedAddDirRoots: [],
          ...(outcome === 'missing'
            ? { error: 'home-missing' }
            : { cwd: demoHome, command: 'claude', args: [], display: 'claude' }),
        });
      },
      openRepo({ requestId }, emit) {
        if (requestId === undefined) throw new Error('Expected a launch request ID');
        emit({ type: 'openRepo:result', requestId, droppedRoots: [], error: 'server-unavailable' });
      },
    },
  });
}
