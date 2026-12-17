import { userEvent, waitFor, within } from 'storybook/test';
import { emptyPipelineConfig } from '../../src/pipeline';
import type { StoryHostSpec } from '../host/story-host';
import { demoActiveSessionId } from './base';
import {
  emptyArchitecture,
  emptyBoard,
  orchardArchitecture,
  orchardBoard,
  orchardPlan,
  proposedArchitecture,
} from './plans';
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

export function projectBoardHost(state: 'populated' | 'empty' | 'card-open'): StoryHostSpec {
  return {
    on: {
      ...reviewHost('populated').on,
      requestBoard({ path }, emit) {
        emit({ type: 'board', path, board: state === 'empty' ? emptyBoard : orchardBoard });
        emit({ type: 'specsList', path, cardIds: state === 'card-open' ? ['preview'] : [] });
      },
      requestPipeline({ path }, emit) {
        emit({ type: 'pipeline', path, config: emptyPipelineConfig() });
      },
      requestSpec({ path, cardId }, emit) {
        emit({ type: 'spec', path, cardId, content: orchardPlan, exists: true });
      },
    },
  };
}

export function projectCanvasHost(
  state: 'populated' | 'empty' | 'proposal-waiting',
): StoryHostSpec {
  return {
    on: {
      ...reviewHost('populated').on,
      requestArchitecture({ path }, emit) {
        emit({
          type: 'architecture',
          path,
          doc: state === 'empty' ? emptyArchitecture : orchardArchitecture,
        });
        if (state === 'proposal-waiting') {
          emit({ type: 'proposal', path, kind: 'architecture', proposed: proposedArchitecture });
        }
      },
    },
  };
}
