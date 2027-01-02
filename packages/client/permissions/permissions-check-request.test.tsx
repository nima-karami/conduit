// @vitest-environment jsdom

import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PolicyDecision, PreviewResult } from '../../workspace/conduit-mcp/policy-types';
import { pickOption, selectField } from '../components/select-field.testing';
import { PermissionsCheckRequest } from './permissions-check-request';

it.each([undefined, 's1'])(
  'checks the exact caller and target with the full draft, caller preset %s',
  async (fixedSessionId) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const decision: PolicyDecision = {
      decision: 'allow',
      reason: { by: 'profile', point: { kind: 'default' }, profileId: 'worker' },
      rule: { when: null, reach: null, move: null },
      grantId: null,
      grantIds: [],
      overrideId: null,
      overrideIds: [],
      deniedTarget: null,
      forcedAsk: false,
    };
    const previewPolicy = vi.fn(
      async (): Promise<PreviewResult | null> => ({
        ok: true,
        decision,
        editToken: 'v1',
        runtime: 'unevaluated',
      }),
    );
    const draft = {
      point: { kind: 'default' as const },
      assignment: { profileId: 'lead' as const, exceptions: [], onScreenOnly: false },
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <PermissionsCheckRequest
          sessions={[
            { id: 's1', label: 'First' },
            { id: 's2', label: 'Second' },
          ]}
          fixedSessionId={fixedSessionId}
          draft={draft}
          expectedToken="v1"
          previewPolicy={previewPolicy}
        />,
      ),
    );
    if (fixedSessionId) expect(host.querySelector('button[aria-label="Session"]')).toBeNull();
    else await pickOption(selectField(host, 'Session'), 'First');
    await pickOption(selectField(host, fixedSessionId ? 'Target' : 'Target session'), 'Second');
    const button = host.querySelector<HTMLButtonElement>('button:not(.selectfield)');
    await act(async () => button?.click());
    expect(previewPolicy).toHaveBeenCalledWith(
      's1',
      { tool: 'close_session', targetSessionId: 's2' },
      draft,
      'v1',
    );
    const result = host.querySelector('[role="status"]');
    expect(result?.textContent).toContain(fixedSessionId ? 'Allow' : 'ALLOW');
    expect(result?.textContent).toContain('Runtime conditions have not been evaluated');
    await pickOption(selectField(host, 'Action'), 'open_file');
    expect(result?.textContent).not.toContain('Runtime conditions have not been evaluated');
    expect(host.textContent).toContain('Absolute file path');
    await act(async () => root.unmount());
    host.remove();
  },
);

it('reports stale policy and ignores an outdated response', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let resolve!: (value: PreviewResult | null) => void;
  const previewPolicy = vi.fn(
    () =>
      new Promise<PreviewResult | null>((done) => {
        resolve = done;
      }),
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const props = {
    sessions: [{ id: 's1', label: 'First' }],
    draft: null,
    expectedToken: 'v1',
    previewPolicy,
  };
  await act(async () => root.render(<PermissionsCheckRequest {...props} />));
  for (const name of ['Session', 'Target session'])
    await pickOption(selectField(host, name), 'First');
  await act(async () => host.querySelector<HTMLButtonElement>('button:not(.selectfield)')?.click());
  await act(async () => root.render(<PermissionsCheckRequest {...props} expectedToken="v2" />));
  await act(async () => resolve({ ok: false, error: 'conflict' }));
  expect(host.textContent).not.toContain('Policy changed');
  await act(async () => host.querySelector<HTMLButtonElement>('button:not(.selectfield)')?.click());
  await act(async () => resolve({ ok: false, error: 'conflict' }));
  expect(host.textContent).toContain('Policy changed');
  await act(async () => root.unmount());
  host.remove();
});

it('says a running check is busy, under the label it was pressed with', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let resolve!: (value: PreviewResult | null) => void;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <PermissionsCheckRequest
        sessions={[{ id: 's1', label: 'First' }]}
        draft={null}
        expectedToken="v1"
        previewPolicy={() =>
          new Promise<PreviewResult | null>((done) => {
            resolve = done;
          })
        }
      />,
    ),
  );
  for (const name of ['Session', 'Target session'])
    await pickOption(selectField(host, name), 'First');
  const button = host.querySelector<HTMLButtonElement>('button:not(.selectfield)');
  await act(async () => button?.click());
  expect(button?.textContent).toBe('Check request');
  expect(button?.getAttribute('aria-busy')).toBe('true');
  expect(button?.querySelector('.drop-mark')).not.toBeNull();
  await act(async () => resolve(null));
  expect(button?.hasAttribute('aria-busy')).toBe(false);
  expect(button?.querySelector('.drop-mark')).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});
