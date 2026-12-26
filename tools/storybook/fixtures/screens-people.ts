import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { RequestView } from '../../../packages/workspace/conduit-mcp/request-types';
import type { TimedMessage } from '../../../packages/workspace/messages/timed-messages';
import type { StoryHostSpec } from '../host/story-host';
import { demoActiveSessionId } from './base';
import { reviewHost, reviewRefsHost } from './review';
import { demoMachine, sideHost } from './screens-side';
import { openNeedsYou, openRight, orchardRequest, workMcpState } from './screens-work';

export function requestHost(end?: 'answered' | 'withdrawn'): StoryHostSpec {
  const active = { ...workMcpState.requests, open: [orchardRequest] };
  const host = sideHost();
  return {
    ...host,
    messages: [{ type: 'mcp:state', state: { ...workMcpState, requests: active } }],
    on: {
      ...host.on,
      'mcp:requestAnswer'({ requestId }, emit) {
        if (!end) throw new Error('Unexpected answer to request');
        const ended: RequestView = {
          ...orchardRequest,
          state: end,
          endedAt: '2026-01-15T10:00:00Z',
          waiting: false,
          waitingUntil: null,
          ...(end === 'withdrawn'
            ? { withdrawnBy: 'requester' }
            : {
                answeredOn: demoMachine.machine,
                answer: {
                  outcome: 'approved',
                  answeredBy: { kind: 'remote', machineId: demoMachine.machine_id },
                  at: '2026-01-15T10:00:00Z',
                },
              }),
        };
        emit({
          type: 'mcp:state',
          state: { ...workMcpState, requests: { ...active, open: [], ended: [ended] } },
        });
        emit({
          type: 'mcp:requestResult',
          requestId,
          result: {
            ok: false,
            reason: 'already_ended',
            request: ended,
            message: 'This request has already ended.',
          },
        });
      },
    },
  };
}

export async function openRequestPopup(page: HTMLElement) {
  await openNeedsYou(page);
  await userEvent.click(
    await within(page).findByText(orchardRequest.title, {
      selector: '.needs-dialog *',
    }),
  );
}

export async function openRequestTab(page: HTMLElement) {
  await openRequestPopup(page);
  await userEvent.click(await within(page).findByRole('button', { name: 'Open as tab' }));
}

export function answerRequest(end: 'answered' | 'withdrawn') {
  return async (page: HTMLElement) => {
    const ui = within(page);
    await userEvent.click(await ui.findByRole('radio', { name: /^Yes$/ }));
    await userEvent.click(await ui.findByRole('button', { name: 'Send' }));
    await ui.findByText(
      end === 'answered'
        ? `Answered on ${demoMachine.machine}`
        : `Withdrawn by ${orchardRequest.requester}`,
      { selector: '.reqtpl-ended' },
    );
  };
}

const schedule: TimedMessage = {
  id: 'tm-catalogue-1',
  sessionId: demoActiveSessionId,
  message: 'Check the preview build',
  kind: 'once',
  nextAt: Date.parse('2026-01-15T10:10:00Z'),
  maxRepeats: 1,
  firedCount: 0,
  state: 'armed',
  origin: 'manual',
  createdAt: Date.parse('2026-01-15T09:55:00Z'),
};

export const scheduleHost: StoryHostSpec = {
  ...sideHost(),
  messages: [{ type: 'timer:state', schedules: [schedule], offer: null }],
};

export async function waitForScheduleTerminal() {
  await waitFor(
    () => {
      const terminals = window.__terms;
      if (!terminals) throw new Error('Schedule terminal registry has not initialized');
      const terminal = terminals[demoActiveSessionId];
      if (!terminal) throw new Error('Schedule terminal has not mounted');
      expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe('README.md');
    },
    { timeout: 10_000 },
  );
}

export async function openSchedule(page: HTMLElement) {
  const ui = within(page);
  const side = await ui.findByRole('treeitem', { name: /Fix login redirect/ });
  await userEvent.click(side);
  const controls = within(
    await ui.findByRole('group', { name: 'Session controls for Fix login redirect' }),
  );
  await userEvent.click(await controls.findByRole('button', { name: /^Timed message —/ }));
  await userEvent.click(await ui.findByRole('menuitem', { name: 'Timed messages…' }));
}

export function compareHost(error: boolean): StoryHostSpec {
  return {
    on: {
      ...reviewHost('populated').on,
      ...reviewRefsHost(error ? 'error' : 'ready').on,
      'git:resolveRange'({ sessionId, repoRoot, preset, requestId }, emit) {
        emit({ type: 'git:resolveRangeResult', sessionId, repoRoot, preset, requestId });
      },
    },
  };
}

export async function openCompare(page: HTMLElement) {
  const ui = within(page);
  await openRight(page, 'Changes');
  await userEvent.click(await ui.findByRole('button', { name: 'Review changes' }));
  await userEvent.click(await ui.findByRole('button', { name: 'Review source' }));
  await userEvent.click(await ui.findByRole('menuitem', { name: 'Compare refs…' }));
}

export function noticeHost(several = false): StoryHostSpec {
  const host = sideHost();
  return {
    ...host,
    on: {
      ...host.on,
      getReleaseNotes(_, emit) {
        emit({
          type: 'releaseNotes',
          version: '0.1.0',
          notes:
            '## Smoother catalogue reviews\n\nThe review keeps your place when a file updates.',
          showToast: true,
        });
        if (several) emit({ type: 'updateStatus', status: 'available', version: '0.2.0' });
      },
      releaseNotesShown() {},
    },
  };
}
