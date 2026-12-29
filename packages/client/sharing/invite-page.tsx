import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { Terminal as IconSession } from 'lucide-react';
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { SpaceMark } from '../dashboard/agents/space-mark';
import { EntryPage, EntryWaiting, problem, useLoaded } from '../pages/entry-page';
import { leaveInPlace, ProviderLinks } from '../pages/sign-in';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { roleIn } from './access';
import { IconMachine, LevelIcon } from './resource-glyph';
import { JOIN_STR as STR } from './sharing-strings';
import './sharing.css';
import { IconWorking } from '../loading/loading';

export function InvitePage() {
  const [token] = useState(() => location.pathname.split('/')[2]);
  return (
    <JoinNetwork
      token={token}
      open={() => location.replace('/')}
      answered={() => history.replaceState(null, '', '/')}
    />
  );
}

const GLYPH = {
  session: () => <IconSession size={16} aria-hidden />,
  machine: () => <IconMachine />,
  space: (name: string) => <SpaceMark name={name} />,
};
type Machine = { id: string; name: string; form?: 'full' | 'lite' };
type Step =
  | { at: 'waiting' }
  | { at: 'declined' }
  | { at: 'already' }
  | { at: 'bring'; network: string; machines: readonly Machine[] };

export function JoinNetwork({
  token,
  open,
  answered,
}: {
  token: string;
  open(): void;
  /** The token isn't needed any more. */
  answered?(): void;
}) {
  const store = useNetworkStore();
  const { cloud } = store;
  const status = useSyncExternalStore(store.subscribe, store.status);
  const directory = useDirectory();
  const load = useCallback(
    (signal: AbortSignal) => cloud.call('GET invites/:token', { params: { token }, signal }),
    [cloud, token],
  );
  const { value: invite, error, retry } = useLoaded(load);
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState<'join' | 'decline' | null>(null);
  const [failure, setFailure] = useState<NetworkErrorCode | null>(null);
  /** The networks they were in before the first Join. */
  const before = useRef<ReadonlySet<string> | null>(null);

  // One answer for every invite that is over: the Cloud keeps nothing about it to tell them apart.
  const over = (why: NetworkErrorCode | null) =>
    why === 'expired' || why === 'not_found' || why === 'invalid';
  // Somebody signed out would only be asked to sign in.
  const leave = status !== 'signed-out' && (
    <div className="entry__actions">
      <button type="button" className="btn btn--page" onClick={open}>
        {STR.open}
      </button>
    </div>
  );
  if (over(error) || over(failure))
    return (
      <EntryPage title={STR.over}>
        <p>{STR.askNew}</p>
        {leave}
      </EntryPage>
    );
  if (!invite) return <EntryWaiting error={error} retry={retry} own={{}} />;

  /** The machines this person may bring, read again because the network is new to them. */
  async function bringable(network: string): Promise<readonly Machine[]> {
    const [fresh, roles] = await Promise.all([
      cloud.call('GET directory'),
      cloud.call('GET networks/:id/roles', { params: { id: network } }),
    ]);
    if (!fresh.ok || !roles.ok) return [];
    const { me, people, machines } = fresh.value;
    const held = roleIn(
      people.find(({ id }) => id === me),
      network,
    );
    const role = roles.value.find(({ id }) => id === held);
    return role?.permissions.includes('machines.bring')
      ? machines.filter(({ owner }) => owner === me)
      : [];
  }
  async function welcome(network: string) {
    const machines = await bringable(network);
    if (machines.length === 0) return open();
    setStep({ at: 'bring', network, machines });
  }
  async function answer(accept: boolean) {
    // Nobody the Cloud knows has answered, so the invite stays open for whoever it is for.
    if (status === 'signed-out') {
      answered?.();
      return setStep({ at: 'declined' });
    }
    setBusy(accept ? 'join' : 'decline');
    setFailure(null);
    if (accept && before.current === null) {
      const now = directory
        ? { ok: true as const, value: directory }
        : await cloud.call('GET directory');
      if (!now.ok) {
        setBusy(null);
        return setFailure(now.error);
      }
      before.current = new Set(now.value.networks.map(({ id }) => id));
    }
    const done = await cloud.call('POST invites/:token/answer', {
      params: { token },
      body: { accept },
    });
    if (!done.ok) {
      setBusy(null);
      return setFailure(done.error);
    }
    answered?.();
    const { network, waiting } = done.value;
    if (waiting) return setStep({ at: 'waiting' });
    if (!network) return setStep({ at: 'declined' });
    if (before.current?.has(network)) return setStep({ at: 'already' });
    await welcome(network);
  }

  const tab = STR.tab(invite.network);
  if (step?.at === 'bring') return <BringMachines {...step} tab={invite.network} open={open} />;
  if (step?.at === 'declined')
    return (
      <EntryPage title={STR.declined} tab={tab}>
        {leave}
      </EntryPage>
    );
  if (step?.at === 'waiting')
    return (
      <EntryPage title={STR.waiting(invite.by.name)} tab={tab}>
        <p>{STR.waitingWhy(invite.by.name)}</p>
        {leave}
      </EntryPage>
    );
  if (step?.at === 'already')
    return (
      <EntryPage title={STR.already(invite.network)} tab={tab}>
        <div className="entry__actions">
          <button type="button" className="btn btn--primary btn--page" onClick={open}>
            {STR.open}
          </button>
        </div>
      </EntryPage>
    );
  return (
    <EntryPage
      title={STR.title(invite.network)}
      about={STR.from(invite.by.name, invite.role)}
      tab={tab}
      error={failure && problem(failure, { no_access: STR.notYours })}
    >
      {invite.shares.length > 0 && (
        <ul className="join__shares">
          {invite.shares.map(({ name, kind, level }, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows have no id and never move
            <li key={i}>
              {GLYPH[kind](name)}
              <bdi title={name}>{name}</bdi>
              <LevelIcon level={level} />
            </li>
          ))}
        </ul>
      )}
      <div className="entry__actions">
        {status === 'signed-out' ? (
          <ProviderLinks to={`/invite/${token}`} />
        ) : failure === 'no_access' ? (
          <a
            className="btn btn--page"
            href={`/sign-in?return=${encodeURIComponent(`/invite/${token}`)}`}
            onClick={leaveInPlace}
          >
            {STR.other}
          </a>
        ) : (
          <button
            type="button"
            className="btn btn--primary btn--page"
            disabled={busy !== null || status === 'loading'}
            aria-busy={busy === 'join' || undefined}
            onClick={() => void answer(true)}
          >
            {busy === 'join' && <IconWorking />}
            {STR.join}
          </button>
        )}
        <button
          type="button"
          className="btn btn--page"
          disabled={busy !== null || status === 'loading'}
          aria-busy={busy === 'decline' || undefined}
          onClick={() => void answer(false)}
        >
          {busy === 'decline' && <IconWorking />}
          {STR.decline}
        </button>
      </div>
    </EntryPage>
  );
}

function BringMachines({
  network,
  machines,
  tab,
  open,
}: {
  network: string;
  machines: readonly Machine[];
  tab: string;
  open(): void;
}) {
  const { cloud } = useNetworkStore();
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function bring() {
    setBusy(true);
    setError(null);
    const done = await cloud.call('POST networks/:id/machines', {
      params: { id: network },
      body: { machines: [...picked] },
    });
    if (done.ok) return open();
    setBusy(false);
    setError(problem(done.error));
  }
  return (
    <EntryPage title={STR.bringTitle} tab={tab} error={error}>
      <ul className="join__machines">
        {machines.map(({ id, name, form }) => (
          <li key={id}>
            <label>
              <input
                type="checkbox"
                checked={picked.includes(id)}
                onChange={(e) =>
                  setPicked(e.target.checked ? [...picked, id] : picked.filter((one) => one !== id))
                }
              />
              <IconMachine form={form} />
              <bdi>{name}</bdi>
            </label>
          </li>
        ))}
      </ul>
      <div className="entry__actions">
        <button
          type="button"
          className="btn btn--primary btn--page"
          disabled={busy || picked.length === 0}
          aria-busy={busy || undefined}
          onClick={() => void bring()}
        >
          {busy && <IconWorking />}
          {STR.bring}
        </button>
        <button type="button" className="btn btn--page" disabled={busy} onClick={open}>
          {STR.skip}
        </button>
      </div>
    </EntryPage>
  );
}
