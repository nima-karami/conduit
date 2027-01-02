// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { WORKER_PROFILE } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type { Assignment, Profile } from '@conduit/workspace/conduit-mcp/policy-types';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { assignmentReviewItems, ReviewChanges } from './review-changes';

it.each([
  { withSource: false, sourceChanged: false },
  { withSource: true, sourceChanged: false },
  { withSource: true, sourceChanged: true },
])(
  'reviews a new role against the source in the reviewed batch ($withSource, $sourceChanged)',
  async ({ withSource, sourceChanged }) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const onApply = vi.fn();
    const reader: Profile = {
      ...WORKER_PROFILE,
      id: 'p-reader',
      name: 'Reader',
      builtIn: false,
      rules: {
        ...WORKER_PROFILE.rules,
        open_file: { ...WORKER_PROFILE.rules.open_file, decision: 'deny' },
      },
    };
    const source = sourceChanged
      ? { ...WORKER_PROFILE, id: 'p-source' as const, name: 'Source', builtIn: false }
      : WORKER_PROFILE;
    const copiedFrom = sourceChanged ? { ...source, rules: reader.rules } : source;
    try {
      await act(async () =>
        root.render(
          <ReviewChanges
            review={{
              ok: true,
              editToken: 'v1',
              digest: 'reviewed',
              consequences: ['native_launch'],
              accessLosses: [],
              nativeChanges: [
                {
                  sessionId: 's1',
                  before: {
                    status: 'available',
                    intent: { family: 'claude', optedIn: true, requested: { mode: 'plan' } },
                  },
                  after: {
                    status: 'available',
                    intent: { family: 'claude', optedIn: true, requested: { mode: 'acceptEdits' } },
                  },
                },
              ],
              before: { profiles: sourceChanged ? [copiedFrom] : [], assignments: [] },
              after: {
                profiles: sourceChanged ? [source, reader] : [reader],
                assignments: [],
              },
              comparison: { ok: false, error: 'unavailable' },
            }}
            items={
              withSource
                ? [
                    {
                      id: reader.id,
                      title: 'New role',
                      before: '—',
                      after: `Reader, from ${source.name}`,
                      changed: false,
                      startsFrom: copiedFrom.id,
                    },
                  ]
                : []
            }
            sessionName={() => 'Runner'}
            pending={false}
            relaunch
            onBack={() => {}}
            onApply={onApply}
          />,
        ),
      );
      const rows = [...document.querySelectorAll('.permission-review__change')].map(
        (row) => row.textContent,
      );
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/Reader · open_file.*Deny/),
          expect.stringMatching(/Runner.*plan → acceptEdits/),
        ]),
      );
      if (withSource) {
        expect(rows).toContainEqual(expect.stringContaining(`Reader, from ${source.name}`));
        expect(rows).not.toContainEqual(expect.stringContaining('Reader · list_sessions'));
      } else {
        expect(rows).toContainEqual(expect.stringMatching(/Reader · list_sessions.*Allow/));
      }
      expect(onApply).not.toHaveBeenCalled();
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'Apply and relaunch',
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

it('reviews role, launch mode and changed exceptions on separate rows', () => {
  const before: Assignment = {
    profileId: 'worker',
    onScreenOnly: false,
    exceptions: [
      { tool: 'send_input', scope: { kind: 'anywhere' }, rule: { decision: 'ask' } },
      { tool: 'close_session', scope: { kind: 'anywhere' }, rule: { decision: 'deny' } },
    ],
  };
  const after: Assignment = {
    ...before,
    profileId: 'p-checker',
    applyNative: true,
    exceptions: [before.exceptions[1], { ...before.exceptions[0], rule: { decision: 'allow' } }],
  };
  const rows = assignmentReviewItems({
    id: 'session:payment',
    title: 'Payment tests',
    before,
    after,
    beforeName: () => 'Worker',
    afterName: () => 'Checker',
    changed: false,
    inheritedBefore: false,
    inheritedAfter: true,
  });
  expect(rows.map(({ title, before, after }) => [title, before, after])).toEqual([
    ['Payment tests · role', 'Worker', 'Checker'],
    ['Payment tests · Use the role’s mode at launch', 'Off', 'On'],
    ['Payment tests · send_input · Anywhere', 'Ask', 'Allow'],
  ]);
});

it('does not show an inheritance change for identical explicit assignments', () => {
  const worker: Assignment = { profileId: 'worker', exceptions: [], onScreenOnly: false };
  expect(
    assignmentReviewItems({
      id: 'session:s1',
      title: 'First',
      before: worker,
      after: worker,
      changed: false,
      beforeName: () => 'Worker',
      afterName: () => 'Worker',
      inheritedBefore: false,
    }),
  ).toEqual([]);
});

it.each([
  { inheritedBefore: true, from: 'Follows default', to: 'Worker', toggle: ['Off', 'On'] },
  { inheritedBefore: false, from: 'Worker', to: 'Follows default', toggle: ['On', 'Off'] },
])(
  'reviews a change in inheritance alongside an on-screen change ($from to $to)',
  ({ inheritedBefore, from, to, toggle }) => {
    const worker: Assignment = { profileId: 'worker', exceptions: [], onScreenOnly: false };
    expect(
      assignmentReviewItems({
        id: 'session:s1',
        title: 'First',
        before: { ...worker, onScreenOnly: !inheritedBefore },
        after: { ...worker, onScreenOnly: inheritedBefore },
        changed: false,
        beforeName: () => 'Worker',
        afterName: () => 'Worker',
        inheritedBefore,
        inheritedAfter: !inheritedBefore,
      }).map(({ title, before, after }) => [title, before, after]),
    ).toEqual([
      ['First · role', from, to],
      ['First · On-screen only', ...toggle],
    ]);
  },
);
