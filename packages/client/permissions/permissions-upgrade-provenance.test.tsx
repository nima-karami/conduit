// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeAll, expect, it, vi } from 'vitest';
import { PermissionsUpgradeDialog } from './permissions-upgrade-dialog';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

it('names agents and roles without listing tool settings', async () => {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  await act(async () =>
    root.render(
      <PermissionsUpgradeDialog
        migration={{
          migratedFrom: 'v0.64',
          acknowledged: false,
          offeredSessionIds: [],
          summary: [
            {
              point: { kind: 'default' },
              provenance: 'resolved-global',
              fields: [{ tool: 'send_input', field: 'access', value: 'off' }],
              profileId: 'worker',
              exceptions: 1,
              onScreenOnly: false,
            },
          ],
        }}
        editToken="v1"
        acknowledge={vi.fn(async () => ({ ok: true as const }))}
        sessions={{}}
        onReview={vi.fn()}
        onReviewSession={vi.fn()}
        onDone={vi.fn()}
      />,
    ),
  );
  expect([...document.querySelectorAll('th')].map((th) => th.textContent)).toEqual([
    'Agents',
    'Role',
    'All agents',
  ]);
  expect(document.body.textContent).toContain('Worker + 1 exception');
  expect(document.body.textContent).not.toMatch(
    /send_input|access off|Activity records|We converted/,
  );
  await act(async () => root.unmount());
  el.remove();
});

it('offers to review only a session that still has an on-screen limit', async () => {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const onReviewSession = vi.fn();
  await act(async () =>
    root.render(
      <PermissionsUpgradeDialog
        migration={{
          migratedFrom: 'v0.64',
          acknowledged: false,
          offeredSessionIds: ['current', 'resolved'],
          summary: [
            {
              point: { kind: 'cli', cli: 'claude' },
              fields: [],
              profileId: 'worker',
              exceptions: 3,
              onScreenOnly: false,
            },
            {
              point: { kind: 'session', sessionId: 'current' },
              fields: [],
              profileId: 'lead',
              exceptions: 0,
              onScreenOnly: true,
            },
          ],
        }}
        editToken="v1"
        acknowledge={vi.fn(async () => ({ ok: true as const }))}
        sessions={{
          current: { name: 'Release review', onScreenOnly: true },
          resolved: { name: 'No longer limited', onScreenOnly: false },
        }}
        onReview={vi.fn()}
        onReviewSession={onReviewSession}
        onDone={vi.fn()}
      />,
    ),
  );
  const rows = Array.from(document.querySelectorAll('tbody tr'), (row) => row.textContent);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain('Claude CodeWorker + 3 exceptions');
  expect(rows[1]).toContain('Release reviewLead · only while on screen');
  const offer = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Review on-screen limit',
  );
  expect(offer).toBeDefined();
  await act(async () => offer?.click());
  expect(onReviewSession).toHaveBeenCalledWith('current');
  await act(async () => root.unmount());
  el.remove();
});
