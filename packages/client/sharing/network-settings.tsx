import type { NetworkResult } from '@conduit/protocol/network/result';
import { useState } from 'react';
import { PersonMark } from '../components/person-mark';
import { SelectField } from '../components/select-field';
import { AccountDialog } from '../pages/account-dialog';
import { problem } from '../pages/entry-page';
import { InSettingsHead } from '../settings/head-slot';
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

/** Settings › Network. */
export function NetworkSettings() {
  const { network, choice } = useNetworkChoice();
  return (
    <section className="network-settings" aria-label={STR.title}>
      {choice && (
        <InSettingsHead>
          <SelectField
            ariaLabel={STR.title}
            value={choice.value}
            options={[...choice.options]}
            onChange={choice.pick}
          />
        </InSettingsHead>
      )}
      {network && <Details key={network.id} network={network} />}
    </section>
  );
}

function Details({ network }: { network: Network }) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'hand-over' | 'delete' | 'leave' | null>(null);
  const offers = useHandOvers();
  const { id } = network;
  const owner = directory?.people.find((person) => person.id === network.owner);
  const mine = network.owner === directory?.me;
  const waiting = offers.value?.find((one) => one.network === id);
  const offeredTo = directory?.people.find((person) => person.id === waiting?.to);
  const edit = name ?? network.name;
  const changed = edit.trim() !== '' && edit.trim() !== network.name;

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
      <HandOverOffers offers={offers.value ?? []} network={id} />
      <form
        className="network-settings__row"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed)
            void run(
              cloud.call('PATCH networks/:id', { params: { id }, body: { name: edit.trim() } }),
            );
        }}
      >
        <span>{STR.name}</span>
        {mine ? (
          <>
            <input
              className="ns-input sharing__input"
              aria-label={STR.name}
              maxLength={NAME_CHARS}
              value={edit}
              onChange={(e) => setName(e.target.value)}
            />
            {changed && (
              <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
                {STR.save}
              </button>
            )}
          </>
        ) : (
          <bdi>{network.name}</bdi>
        )}
      </form>
      <div className="network-settings__row">
        <span>{STR.owner}</span>
        {owner && (
          <>
            <PersonMark person={owner} decorative />
            <bdi>{owner.name}</bdi>
          </>
        )}
        {mine && !waiting && (
          <button type="button" className="btn btn--sm" onClick={() => setDialog('hand-over')}>
            {STR.handOver}
          </button>
        )}
      </div>
      {mine && waiting && (
        <div className="network-settings__row">
          <span>{STR.waitingFor(offeredTo?.name)}</span>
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
        </div>
      )}
      <button
        type="button"
        className="btn btn--danger network-settings__end"
        onClick={() => setDialog(mine ? 'delete' : 'leave')}
      >
        {mine ? STR.delete : STR.leave}
      </button>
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
          className="ns-input sharing__input"
          aria-label={STR.type(name)}
          autoComplete="off"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
    </FormDialog>
  );
}
