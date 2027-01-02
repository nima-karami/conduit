import type { NetworkResult } from '@conduit/protocol/network/result';
import { useState } from 'react';
import { PersonMark } from '../components/person-mark';
import { SelectField } from '../components/select-field';
import { AccountDialog } from '../pages/account-dialog';
import { problem } from '../pages/entry-page';
import { ItemRow, Section, useSavedField } from '../settings/rows';
import type { SettingGroup } from '../settings/setting-groups';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { type Person, peopleIn } from './access';
import { edited } from './cloud-values';
import { FormDialog, useCloseTo } from './form-dialog';
import { HandOverOffers, useHandOvers } from './hand-over-offers';
import { LeaveEffect } from './leaving-effect';
import { useNetworkChoice } from './network-choice';
import { PeopleField } from './people-field';
import { NETWORK_STR as STR } from './sharing-strings';
import './sharing.css';

const NAME_CHARS = 80;
type Network = { id: string; name: string; owner: string };

const NETWORK_CONTROLS = [
  { id: 'pick', name: STR.title, words: [] },
  { id: 'name', name: STR.name, words: ['network name', 'rename network'] },
  { id: 'owner', name: STR.owner, words: ['hand over network', 'transfer ownership'] },
  { id: 'end', name: 'Membership', words: ['leave network', 'delete network'] },
] as const;
type NetworkControl = (typeof NETWORK_CONTROLS)[number]['id'];

export function networkSearchRows(): SettingGroup[][] {
  return [
    [
      {
        title: '',
        rows: NETWORK_CONTROLS.map(({ id, name, words }) => ({
          name,
          words,
          whole: true,
          control: <NetworkSettings only={id} />,
        })),
      },
    ],
  ];
}

/** Settings › Network. */
export function NetworkSettings({ only }: { only?: NetworkControl } = {}) {
  const { network, choice } = useNetworkChoice();
  return (
    <section className="network-settings" aria-label={STR.title}>
      {network && <Details key={network.id} network={network} choice={choice} only={only} />}
    </section>
  );
}

function Details({
  network,
  choice,
  only,
}: {
  network: Network;
  choice: ReturnType<typeof useNetworkChoice>['choice'];
  only?: NetworkControl;
}) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const [saved, setSaved] = useState<{ previous: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'hand-over' | 'delete' | 'leave' | null>(null);
  const offers = useHandOvers();
  const { id } = network;
  const owner = directory?.people.find((person) => person.id === network.owner);
  const mine = network.owner === directory?.me;
  const waiting = offers.value?.find((one) => one.network === id);
  const incoming = waiting && waiting.to === directory?.me;
  const offeredTo = directory?.people.find((person) => person.id === waiting?.to);
  const shows = (control: NetworkControl) => only === undefined || only === control;
  const name = saved?.previous === network.name ? saved.value : network.name;
  const field = useSavedField({
    value: name,
    failed: 'Could not save the network name.',
    async save(next) {
      if (!next || next.length > NAME_CHARS) return false;
      const result = await cloud.call('PATCH networks/:id', {
        params: { id },
        body: { name: next },
      });
      if (!result.ok) return false;
      setSaved({ previous: network.name, value: next });
      edited();
      return true;
    },
  });

  async function run(work: Promise<NetworkResult<unknown>>) {
    setBusy(true);
    setError(null);
    const done = await work;
    setBusy(false);
    edited();
    if (!done.ok) setError(problem(done.error));
    return done;
  }
  return (
    <>
      <p className="network-settings__error" role="alert">
        {error ?? (offers.error && problem(offers.error))}
      </p>
      <div className={only ? undefined : 'network-settings__columns'}>
        <div>
          {shows('pick') && choice && (
            <Section title={STR.title}>
              <SelectField
                ariaLabel={STR.title}
                value={choice.value}
                options={[...choice.options]}
                onChange={choice.pick}
              />
            </Section>
          )}
          {shows('name') && (
            <Section title={STR.name} controlClassName="network-settings__name-control">
              {mine ? (
                <input
                  className="ns-input network-settings__name"
                  aria-label={STR.name}
                  maxLength={NAME_CHARS}
                  {...field}
                />
              ) : (
                <bdi>{network.name}</bdi>
              )}
            </Section>
          )}
        </div>
        <div>
          {shows('owner') && (
            <>
              <HandOverOffers offers={offers.value ?? []} network={id} />
              {incoming ? null : mine && waiting ? (
                <ItemRow
                  name={STR.owner}
                  detail={STR.waitingFor(offeredTo?.name)}
                  control={
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={busy}
                      onClick={() =>
                        void run(cloud.call('DELETE networks/:id/hand-over', { params: { id } }))
                      }
                    >
                      {STR.cancelHandOver}
                    </button>
                  }
                />
              ) : (
                <ItemRow
                  name={STR.owner}
                  detail={mine ? 'You' : owner?.name}
                  icon={!mine && owner && <PersonMark person={owner} decorative />}
                  control={
                    mine && (
                      <button type="button" className="btn" onClick={() => setDialog('hand-over')}>
                        {STR.handOver}
                      </button>
                    )
                  }
                />
              )}
            </>
          )}
          {shows('end') && (
            <div data-setting="Membership" tabIndex={-1}>
              <Section title={mine ? STR.delete.replace(/…$/, '') : STR.leave.replace(/…$/, '')}>
                <button
                  type="button"
                  className="btn btn--danger"
                  aria-label={mine ? STR.delete : STR.leave}
                  onClick={() => setDialog(mine ? 'delete' : 'leave')}
                >
                  {mine ? `${STR.deleteAction}…` : `${STR.leaveAction}…`}
                </button>
              </Section>
            </div>
          )}
        </div>
      </div>
      {dialog === 'hand-over' && (
        <HandOverDialog network={network} onClose={() => setDialog(null)} />
      )}
      {dialog === 'delete' && <DeleteDialog network={network} onClose={() => setDialog(null)} />}
      {dialog === 'leave' && (
        <AccountDialog
          question={{
            title: STR.leaveTitle(network.name),
            body: <LeaveEffect network={id} />,
            confirm: {
              label: STR.leaveAction,
              danger: true,
              run: () => cloud.call('POST networks/:id/leave', { params: { id } }),
            },
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function HandOverDialog({ network, onClose: onClosed }: { network: Network; onClose(): void }) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const onClose = useCloseTo(onClosed);
  const [picked, setPicked] = useState<readonly Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [to] = picked;
  /** The hand-over this one takes back. Its person may be out of the owner's sight, and then has no name. */
  const [replaces, setReplaces] = useState<{ name?: string } | null>(null);
  const people = directory
    ? peopleIn(directory, network.id).filter(({ id }) => id !== network.owner)
    : [];
  async function handOver() {
    if (!to) return;
    setBusy(true);
    setError(null);
    if (replaces === null) {
      // The Cloud keeps one offer, and another window may have made it.
      const offers = await cloud.call('GET hand-overs');
      if (!offers.ok) {
        setBusy(false);
        return setError(problem(offers.error));
      }
      const waiting = offers.value.find((one) => one.network === network.id && one.to !== to.id);
      if (waiting) {
        setBusy(false);
        return setReplaces({ name: people.find(({ id }) => id === waiting.to)?.name });
      }
    }
    const done = await cloud.call('POST networks/:id/hand-over', {
      params: { id: network.id },
      body: { to: to.id },
    });
    if (done.ok) {
      edited();
      return onClose();
    }
    setBusy(false);
    setError(problem(done.error));
  }
  return (
    <FormDialog
      title={STR.handOverTitle(network.name)}
      action={STR.handOverAction}
      ready={to !== undefined}
      busy={busy}
      error={error}
      onSubmit={() => void handOver()}
      onClose={onClose}
    >
      <PeopleField
        single
        people={people}
        picked={picked}
        onChange={(next) => {
          setPicked(next);
          setReplaces(null);
        }}
      />
      {people.length === 0 && <p className="sharing__why">{STR.nobody}</p>}
      {to && <p className="sharing__why">{STR.handOverEffect(to.name)}</p>}
      {replaces !== null && (
        <p className="sharing__why" role="status">
          {STR.replaces(replaces.name)}
        </p>
      )}
    </FormDialog>
  );
}

function DeleteDialog({
  network: { id, name },
  onClose: onClosed,
}: {
  network: Network;
  onClose(): void;
}) {
  const { cloud } = useNetworkStore();
  const onClose = useCloseTo(onClosed);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    setError(null);
    const done = await cloud.call('DELETE networks/:id', { params: { id }, body: { name } });
    if (done.ok) return onClose();
    setBusy(false);
    setError(problem(done.error));
  }
  return (
    <FormDialog
      title={STR.deleteTitle(name)}
      action={STR.deleteAction}
      danger
      ready={typed.trim() === name}
      busy={busy}
      error={error}
      onSubmit={() => void remove()}
      onClose={onClose}
    >
      <p className="sharing__why">{STR.deleteEffect}</p>
      <label className="ns__section">
        <span className="ns__label sharing__type">{STR.type(name)}</span>
        <input
          autoFocus
          className="ns-input network-settings__name"
          aria-label={STR.type(name)}
          autoComplete="off"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
    </FormDialog>
  );
}
