// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { BUILT_IN_PROFILES, WORKER_PROFILE } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  LocalPolicyEdit,
  PolicyUiState,
  Profile,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type { ConfigOp, ConfigReply } from '@conduit/workspace/contracts/machine-config';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { McpSection } from '../agent-setup/mcp-section';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';

vi.mock('../messages/use-conduit-mcp', () => ({ useConduitMcp: () => ({}) }));
vi.mock('../agent-setup/use-permission-machines', () => ({ usePermissionMachines: () => [] }));

it('reviews the selected replacement and checks it again after a stale save', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const role: Profile = { ...WORKER_PROFILE, id: 'p-review', name: 'Reviewer', builtIn: false };
  const assignment = { profileId: role.id, exceptions: [], onScreenOnly: false };
  const saved: PolicyUiState = {
    batchEdits: true,
    editToken: 'first',
    saveError: null,
    backupWarning: null,
    readOnly: false,
    profiles: [...BUILT_IN_PROFILES, role],
    assignments: [{ point: { kind: 'default' }, assignment }],
    sessions: {},
    grants: [],
    legacy: { global: {}, byCli: {}, sessions: {} },
  };
  const replacement: LocalPolicyEdit = {
    kind: 'delete-profile',
    profileId: role.id,
    replacement: 'lead',
  };
  const mcp = { state: { policy: saved } } as ConduitMcpApi;
  let current = saved;
  const send = vi.fn(async (op: ConfigOp): Promise<ConfigReply> => {
    if (op.op === 'policy.batch.review')
      return {
        ok: true,
        result: {
          op: 'policyBatchReview',
          requestId: op.requestId,
          editToken: current.editToken,
          digest: `digest-${current.editToken}`,
          before: current,
          after: {
            profiles: BUILT_IN_PROFILES.slice(),
            assignments: [
              { point: { kind: 'default' }, assignment: { ...assignment, profileId: 'lead' } },
            ],
          },
          consequences: [],
          accessLosses: [],
          nativeChanges: [],
          comparison: { ok: false, error: 'unavailable' },
        },
      };
    if (op.op === 'policy.batch.save') {
      current = {
        ...saved,
        editToken: 'next',
        profiles: [...BUILT_IN_PROFILES, { ...role, name: 'Updated reviewer' }],
      };
      return {
        ok: false,
        error: 'stale',
        message: 'Changed',
        current: { op: 'policy', rev: 'next', policy: current },
      };
    }
    throw new Error(`Unexpected operation ${op.op}`);
  });
  const press = async (label: string, query = 'button') => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>(query)).find(
      (item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label,
    );
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => {
      button.focus();
      button.click();
    });
  };
  try {
    await act(async () =>
      root.render(
        <McpSection
          tab="roles"
          mcp={mcp}
          config={send}
          onTabChange={() => {}}
          serverConnected
          sessions={[]}
          activityScope={{}}
          registerBack={() => {}}
        />,
      ),
    );
    const row = Array.from(host.querySelectorAll<HTMLElement>('tbody tr')).find((entry) =>
      entry.textContent?.startsWith('Reviewer'),
    );
    expect(row).toBeDefined();
    await act(async () => row?.click());
    expect(document.activeElement?.textContent).toBe('Reviewer');
    await press('Delete');
    await press('Replacement role');
    await press('Lead', '[role="menuitem"]');
    await press('Review', '[role="dialog"] button');
    expect(send).not.toHaveBeenCalled();
    await press('Review', '.permission-stage-bar button');
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: 'policy.batch.review', edits: [replacement] }),
    );
    expect(document.querySelector('.permission-review__changes')?.textContent).toContain(
      'Reviewer → Lead',
    );
    await press('Apply', '[role="dialog"] button');
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        op: 'policy.batch.save',
        edits: [replacement],
        editToken: 'first',
        digest: 'digest-first',
      }),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('Permissions changed');
    expect(document.activeElement).toBe(host.querySelector('.permission-stage-bar .btn--primary'));
    expect(send.mock.calls.filter(([op]) => op.op === 'policy.batch.save')).toHaveLength(1);
    await press('Review', '.permission-stage-bar button');
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: 'policy.batch.review', edits: [replacement] }),
    );
    expect(document.querySelector('.permission-review__changes')?.textContent).toContain(
      'Updated reviewer → Lead',
    );
    expect(document.querySelector('.permission-review__changes')?.textContent).toContain(
      'Changed elsewhere',
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
