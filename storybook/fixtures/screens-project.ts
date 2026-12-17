import { userEvent, waitFor, within } from 'storybook/test';
import type { StoryHostSpec } from '../host/story-host';
import { demoActiveSessionId } from './base';
import { commitFilesHost, reviewHistoryHost, reviewHost, reviewSubject } from './review';

export async function openProjectCommand(page: HTMLElement, label: string) {
  await waitFor(
    () => {
      const terminal = window.__terms?.[demoActiveSessionId];
      if (
        terminal?.buffer.active.getLine(2)?.translateToString(true) !== 'README.md' ||
        !terminal.modes.bracketedPasteMode
      ) {
        throw new Error('The terminal has not rendered its startup output');
      }
    },
    { timeout: 10_000 },
  );
  const ui = within(page);
  await userEvent.click(
    await ui.findByRole('button', { name: /^Search sessions, agents, files$/ }),
  );
  await userEvent.type(
    await ui.findByPlaceholderText('Search files & sessions, or type > for commands…'),
    `>${label}`,
  );
  const command = await ui.findByText(
    (_, element) => element?.matches('.palette__title') === true && element.textContent === label,
  );
  await userEvent.click(command);
}

export function openProjectHistory(page: HTMLElement) {
  return openProjectCommand(page, 'View commit history');
}

export async function selectProjectCommit(page: HTMLElement) {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('option', { name: new RegExp(reviewSubject) }));
}

export function projectHistoryHost(
  state: 'ready' | 'empty' | 'loading',
  commit: 'ready' | 'loading' = 'ready',
): StoryHostSpec {
  return {
    on: {
      ...reviewHost('populated').on,
      ...reviewHistoryHost(state).on,
      ...commitFilesHost(commit).on,
    },
  };
}
