import { type Level, level, type Role } from '@conduit/protocol/network/access';
import type { CloudBody } from '@conduit/protocol/network/cloud-api';
import { useState } from 'react';
import { PersonMark } from '../../components/person-mark';
import { AccountDialog } from '../../pages/account-dialog';
import { problem } from '../../pages/entry-page';
import { isBelow, lowest, type Person, within } from '../../sharing/access';
import { edited } from '../../sharing/cloud-values';
import { FormDialog, useCloseTo } from '../../sharing/form-dialog';
import { LevelField } from '../../sharing/level-field';
import { SHARING_STR } from '../../sharing/sharing-strings';
import { useNetworkStore } from '../../shell/seams';
import { ROLES_STR as STR } from './people-strings';
import { roleLoss } from './role-loss';

type Draft = CloudBody<'POST networks/:id/roles'>;
type Grantable = keyof typeof STR.permission;
const PERMISSIONS = Object.keys(STR.permission) as Grantable[];
const NAME_CHARS = 40;

const isRole = (value: unknown): value is Role =>
  typeof value === 'object' && value !== null && 'revision' in value;

export function RoleDialog({
  network,
  role,
  from,
  mine,
  people,
  onClose: onClosed,
}: {
  network: string;
  /** The one to change. Without it a new one is made. */
  role?: Role;
  /** Where a new one starts. */
  from?: Role;
  mine: Role | undefined;
  /** Who has it now. */
  people: readonly Person[];
  onClose(): void;
}) {
  const { cloud } = useNetworkStore();
  const onClose = useCloseTo(onClosed);
  const source = role ?? from;
  const [name, setName] = useState(role?.name ?? (from ? STR.copyOf(from.name) : ''));
  const [maxLevel, setMaxLevel] = useState<Level>(
    source ? lowest([source.maxLevel, ...(from && mine ? [mine.maxLevel] : [])]) : 'view',
  );
  const [permissions, setPermissions] = useState<readonly Grantable[]>(
    PERMISSIONS.filter(
      (one) => source?.permissions.includes(one) && (!from || mine?.permissions.includes(one)),
    ),
  );
  /** What the people who have it have now. */
  const [saved, setSaved] = useState(role);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft: Draft = { name: name.trim(), maxLevel, permissions: [...permissions] };
  const below = isBelow({ ...draft, permissions: [...permissions] }, mine);

  async function save() {
    setBusy(true);
    setError(null);
    const done = role
      ? await cloud.call('PUT networks/:id/roles/:role', {
          params: { id: network, role: role.id },
          body: { ...draft, revision: saved?.revision ?? role.revision },
        })
      : await cloud.call('POST networks/:id/roles', { params: { id: network }, body: draft });
    edited();
    if (done.ok) return onClose();
    setBusy(false);
    const { current } = done;
    if (done.error === 'conflict' && isRole(current)) {
      setName(current.name);
      setMaxLevel(current.maxLevel);
      setPermissions(PERMISSIONS.filter((one) => current.permissions.includes(one)));
      setSaved(current);
      return setError(STR.stale);
    }
    setError(problem(done.error, { conflict: STR.taken, no_access: STR.tooMuch }));
  }
  const loss = saved && people.length > 0 ? roleLoss(people.length, saved, draft) : [];
  if (asking)
    return (
      <AccountDialog
        question={{
          title: STR.saveTitle(draft.name),
          body: loss.join('\n'),
          cancel: SHARING_STR.back,
          confirm: {
            label: STR.save,
            danger: true,
            // A refusal is shown in the form, where it can be put right.
            run: async () => {
              await save();
              return { ok: true, value: null };
            },
          },
        }}
        onClose={() => setAsking(false)}
      />
    );
  return (
    <FormDialog
      title={role ? STR.editTitle : STR.add}
      action={role ? STR.save : STR.create}
      ready={draft.name !== '' && below}
      busy={busy}
      error={error ?? (mine && !below ? STR.tooMuch : null)}
      start={
        people.length > 0 && (
          <span className="roles__affected">
            {people.slice(0, 5).map((person) => (
              <PersonMark key={person.id} person={person} />
            ))}
            {people.length > 5 && <span>+{people.length - 5}</span>}
          </span>
        )
      }
      onSubmit={() => (loss.length > 0 ? setAsking(true) : void save())}
      onClose={onClose}
    >
      <label className="ns__section">
        <span className="ns__label">{STR.name}</span>
        <input
          autoFocus
          className="ns-input sharing__input"
          aria-label={STR.name}
          maxLength={NAME_CHARS}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="ns__section">
        <span className="ns__label">{STR.columns.upTo}</span>
        <LevelField
          label={STR.columns.upTo}
          levels={level.options}
          value={maxLevel}
          onChange={setMaxLevel}
          reason={(one) => (mine && !within(one, mine.maxLevel) ? STR.tooHigh : null)}
        />
      </div>
      <ul className="roles__permissions">
        {PERMISSIONS.map((one) => (
          <li key={one}>
            <label title={mine?.permissions.includes(one) ? undefined : STR.tooHigh}>
              <input
                type="checkbox"
                checked={permissions.includes(one)}
                disabled={!mine?.permissions.includes(one)}
                onChange={(e) =>
                  setPermissions(
                    PERMISSIONS.filter((other) =>
                      other === one ? e.target.checked : permissions.includes(other),
                    ),
                  )
                }
              />
              {STR.permission[one]}
            </label>
          </li>
        ))}
      </ul>
    </FormDialog>
  );
}

export const upTo = (role: Role) => SHARING_STR.level[role.maxLevel];
