import { pointKey } from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  LocalPolicyEdit,
  PolicyUiState,
  Profile,
  ProfileId,
} from '@conduit/workspace/conduit-mcp/policy-types';
import { useLayoutEffect, useRef, useState } from 'react';
import { SelectField } from '../components/select-field';
import { useLibraryState } from '../library/library-state';
import { PermissionsRoleList } from './permissions-role-list';
import { PermissionDialog } from './review-changes';
import { RolePage } from './role-page';

type RoleDialog =
  | { kind: 'new'; name: string; from: ProfileId }
  | { kind: 'delete'; from: ProfileId };

export function RolesTable({
  policy,
  saved,
  selectedId,
  select,
  stage,
  drop,
  readOnly,
  libraryHere,
  onViewAgents,
  onOpenLibrary,
}: {
  policy: PolicyUiState;
  saved: PolicyUiState;
  selectedId: ProfileId | null;
  select(id: ProfileId | null): void;
  stage(edit: LocalPolicyEdit, startsFrom?: ProfileId): boolean;
  drop(edit: LocalPolicyEdit): void;
  readOnly: boolean;
  libraryHere: boolean;
  onViewAgents(): void;
  onOpenLibrary?(): void;
}) {
  const { config: libraryConfig } = useLibraryState();
  const [dialog, setDialog] = useState<RoleDialog | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const profile = policy.profiles.find(({ id }) => id === selectedId);
  const original = saved.profiles.find(({ id }) => id === selectedId);
  const roles = policy.profiles;
  const options = roles.map(({ id, name }) => ({ value: id, label: name }));
  const initial =
    policy.assignments.find(({ point }) => point.kind === 'default')?.assignment.profileId ??
    'worker';
  const usage = new Map<ProfileId, number>();
  const assignments = new Map(
    policy.assignments.map(({ point, assignment }) => [pointKey(point), assignment]),
  );
  for (const [sessionId, effective] of Object.entries(policy.sessions)) {
    const explicit = assignments.get(pointKey({ kind: 'session', sessionId }));
    const cli =
      effective.launchedCli &&
      assignments.get(pointKey({ kind: 'cli', cli: effective.launchedCli }));
    const role = explicit?.profileId ?? (cli || null)?.profileId ?? initial;
    usage.set(role, (usage.get(role) ?? 0) + 1);
  }
  const occupied = profile ? (usage.get(profile.id) ?? 0) : 0;
  const replacementLabel =
    occupied === 0
      ? 'Replacement role'
      : occupied === 1
        ? 'Its 1 agent moves to'
        : `Its ${occupied} agents move to`;
  const closeRole = () => {
    setDialog(null);
    select(null);
  };
  useLayoutEffect(() => {
    if (selectedId || !restore.current) return;
    const returnLabel = restore.current.textContent;
    const rows = root.current?.querySelectorAll<HTMLElement>('.permissions-role-list__row');
    const returnRow = Array.from(rows ?? []).find((row) => row.textContent === returnLabel);
    (returnRow ?? root.current?.querySelector<HTMLElement>('button'))?.focus();
    restore.current = null;
  }, [selectedId]);

  const show = (selected: Profile) => {
    restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    select(selected.id);
  };
  const newRole = (from: ProfileId, name: string) => setDialog({ kind: 'new', from, name });
  const closeDialog = () => setDialog(null);
  const create = () => {
    if (dialog?.kind !== 'new') return;
    const source = roles.find(({ id }) => id === dialog.from);
    const name = dialog.name.trim();
    if (!source || !name) return;
    const next: Profile = {
      ...structuredClone(source),
      id: `p-${crypto.randomUUID()}`,
      name,
      builtIn: false,
    };
    if (stage({ kind: 'profile', profile: next }, source.id)) {
      select(next.id);
      closeDialog();
    }
  };
  const remove = () => {
    if (!profile || dialog?.kind !== 'delete') return;
    if (stage({ kind: 'delete-profile', profileId: profile.id, replacement: dialog.from }))
      closeRole();
  };

  return (
    <div className="permission-roles-table" ref={root}>
      {profile ? (
        <RolePage
          key={profile.id}
          profile={profile}
          usage={occupied}
          unsaved={!original}
          readOnly={readOnly}
          libraryHere={libraryHere}
          onBack={closeRole}
          onShowAgents={onViewAgents}
          onDuplicate={() => newRole(profile.id, `${profile.name} copy`)}
          onDelete={() => {
            if (!original) {
              drop({ kind: 'profile', profile });
              closeRole();
              return;
            }
            setDialog({ kind: 'delete', from: initial === profile.id ? 'worker' : initial });
          }}
          onChange={(next) => stage({ kind: 'profile', profile: next })}
          onOpenLibrary={onOpenLibrary}
        />
      ) : (
        <PermissionsRoleList
          profiles={roles}
          selectedId={null}
          usage={usage}
          newAgentRole={initial}
          readOnly={readOnly}
          libraryHere={libraryHere}
          libraryConfig={libraryConfig}
          onSelect={show}
          onNew={() => newRole('worker', '')}
        />
      )}
      {dialog?.kind === 'new' && (
        <PermissionDialog title="New role" onClose={closeDialog}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              create();
            }}
          >
            <label className="permission-role-line">
              Name
              <input
                value={dialog.name}
                maxLength={80}
                required
                data-modal-default
                onChange={(event) => setDialog({ ...dialog, name: event.target.value })}
              />
            </label>
            <label className="permission-role-line">
              Start from
              <SelectField
                ariaLabel="Start from"
                value={dialog.from}
                options={options}
                onChange={(value) => {
                  const from = roles.find(({ id }) => id === value)?.id;
                  if (from) setDialog({ ...dialog, from });
                }}
              />
            </label>
            <div className="confirm__actions">
              <button className="btn" type="button" onClick={closeDialog}>
                Cancel
              </button>
              <button
                className="btn btn--primary"
                type="submit"
                disabled={!dialog.name.trim() || readOnly}
              >
                Create
              </button>
            </div>
          </form>
        </PermissionDialog>
      )}
      {dialog?.kind === 'delete' && profile && (
        <PermissionDialog title={`Delete ${profile.name}`} onClose={closeDialog}>
          <label className="permission-role-line">
            {replacementLabel}
            <SelectField
              ariaLabel={replacementLabel}
              value={dialog.from}
              options={options.filter(({ value }) => value !== profile.id)}
              onChange={(value) => {
                const from = roles.find(({ id }) => id === value)?.id;
                if (from) setDialog({ ...dialog, from });
              }}
            />
          </label>
          <div className="confirm__actions">
            <button className="btn" type="button" onClick={closeDialog} data-modal-default>
              Cancel
            </button>
            <button className="btn btn--primary" type="button" onClick={remove} disabled={readOnly}>
              Review
            </button>
          </div>
        </PermissionDialog>
      )}
    </div>
  );
}
