import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { AtSign as IconAt, LogOut as IconLeave } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from 'react';
import * as z from 'zod';
import { EmptyState } from '../../components/empty-state';
import { PersonMark } from '../../components/person-mark';
import { IconCheck, IconClose, IconCopy } from '../../icons';
import { useSlidingFill } from '../../motion/sliding-fill';
import { AccountDialog, type AccountQuestion } from '../../pages/account-dialog';
import { lastUsed } from '../../pages/account-strings';
import { problem } from '../../pages/entry-page';
import { nameOf, type Person } from '../../sharing/access';
import { edited, useCloudValue } from '../../sharing/cloud-values';
import { HandOverOffers, useHandOvers } from '../../sharing/hand-over-offers';
import { LeaveEffect } from '../../sharing/leaving-effect';
import { INVITE_STR, NETWORK_STR, SHARING_STR } from '../../sharing/sharing-strings';
import { useKeptFocus } from '../../sharing/use-kept-focus';
import { DashPanel } from '../../shell/dashboard-panel';
import { signInAgain } from '../../shell/passkey';
import { useNavigation, useNetworkStore } from '../../shell/seams';
import { PEOPLE_STR as STR } from './people-strings';
import type { PeopleNetwork } from './use-people';

type Invite = CloudAnswer<'GET networks/:id/invites'>[number];

function moveBetweenRows(e: KeyboardEvent<HTMLElement>) {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.people__row')];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
  if (next === undefined || at === -1) return;
  e.preventDefault();
  rows[Math.max(0, Math.min(next, rows.length - 1))]?.focus();
}

export function Everyone({
  here,
  shown,
  picked,
  filtering,
  onClear,
}: {
  here: PeopleNetwork;
  shown: readonly Person[];
  picked: string | undefined;
  filtering: boolean;
  onClear(): void;
}) {
  const { go } = useNavigation();
  const offers = useHandOvers();
  const list = useRef<HTMLDivElement>(null);
  useSlidingFill(list, '.people__row[aria-current]');
  const stop = shown.find(({ id }) => id === picked) ?? shown[0];
  return (
    <DashPanel surface="col-0" ref={list} tabIndex={-1} className="people__list">
      <HandOverOffers offers={offers.value ?? []} />
      <Suspended key={here.network.id} here={here} />
      {shown.length === 0 && filtering ? (
        <EmptyState
          title={STR.noMatch}
          action={
            <button type="button" className="btn btn--sm" onClick={onClear}>
              {STR.clear}
            </button>
          }
        />
      ) : (
        <ul onKeyDown={moveBetweenRows}>
          {shown.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="people__row"
                title={[person.email, STR.seen(lastUsed(person.lastSeen))]
                  .filter(Boolean)
                  .join('\n')}
                aria-current={person.id === picked ? 'true' : undefined}
                tabIndex={person === stop ? 0 : -1}
                onClick={() =>
                  go({ view: 'dashboard', section: 'people', page: { person: person.id } })
                }
              >
                <PersonMark person={person} decorative />
                <span className="people__who">
                  <bdi>{person.name}</bdi>
                  <span>{here.roleOf(person)?.name}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!filtering && here.may('people.manage') && <Invites here={here} list={list} />}
    </DashPanel>
  );
}

function Invites({ here, list }: { here: PeopleNetwork; list: RefObject<HTMLDivElement | null> }) {
  useKeptFocus(list);
  const { cloud } = useNetworkStore();
  const id = here.network.id;
  const invites = useCloudValue(
    useCallback(
      (signal: AbortSignal) => cloud.call('GET networks/:id/invites', { params: { id }, signal }),
      [cloud, id],
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);
  async function run(work: Promise<NetworkResult<unknown>>) {
    setError(null);
    const done = await work;
    edited();
    if (!done.ok) setError(problem(done.error, { no_access: STR.notYourInvite }));
    return done;
  }
  async function copyLink(invite: string) {
    setError(null);
    setCopied(null);
    const made = await cloud.call('POST networks/:id/invites/:invite/link', {
      params: { id, invite },
    });
    if (!made.ok) return setError(problem(made.error, { no_access: STR.cantShareAll }));
    await navigator.clipboard.writeText(made.value.url).then(
      () => setCopied(invite),
      () => setError(STR.notCopied),
    );
  }
  const answer = (invite: Invite, accept: boolean) =>
    cloud.call('POST networks/:id/invites/:invite/confirm', {
      params: { id, invite: invite.id },
      body: { accept },
    });
  function askLetIn(invite: Invite, waiting: NonNullable<Invite['waiting']>) {
    const given = invite.shares.flatMap(({ on, level }) => {
      const what = level === 'view' ? null : nameOf(here.directory, on);
      return what?.machine ? [what] : [];
    });
    setQuestion({
      title: STR.letInTitle(waiting.name),
      body: [
        waiting.email,
        ...(given.length > 0
          ? [
              SHARING_STR.controlEffect(
                [waiting.name],
                [...new Set(given.flatMap(({ machine }) => machine ?? []))],
                given.some(({ on }) => on.kind === 'machine'),
              ),
            ]
          : []),
      ].join('\n\n'),
      cancel: SHARING_STR.back,
      confirm: {
        label: STR.letInAction,
        run: async () => {
          const done = await answer(invite, true);
          edited();
          return done;
        },
        own: { no_access: STR.notYourInvite },
      },
    });
  }
  const failure = error ?? (invites.error && problem(invites.error));
  return (
    <>
      <p className="people__error" role="alert">
        {failure}
      </p>
      <ul>
        {invites.value?.map((invite) => {
          const { waiting } = invite;
          const who = waiting?.name ?? invite.email ?? STR.link;
          const role = here.roles.find((one) => one.id === invite.role)?.name;
          return (
            <li key={invite.id} className="people__invite">
              <span className="people__at" aria-hidden>
                <IconAt size={14} />
              </span>
              <span className="people__who">
                <bdi title={waiting?.email ?? invite.email ?? undefined}>{who}</bdi>
                <span>
                  {role} · {INVITE_STR.daysLeft(invite.expiresAt)}
                </span>
              </span>
              {waiting && (
                <button
                  type="button"
                  className="iconbtn"
                  aria-label={STR.letIn(waiting.name)}
                  title={STR.letIn(waiting.name)}
                  onClick={() => askLetIn(invite, waiting)}
                >
                  <IconCheck size={14} />
                </button>
              )}
              {!waiting && (
                <button
                  type="button"
                  className="iconbtn"
                  aria-label={copied === invite.id ? STR.copied : STR.copyLink(who)}
                  title={copied === invite.id ? STR.copied : STR.copyLink(who)}
                  onClick={() => void copyLink(invite.id)}
                >
                  {copied === invite.id ? <IconCheck size={14} /> : <IconCopy size={14} />}
                </button>
              )}
              <button
                type="button"
                className="iconbtn"
                aria-label={waiting ? STR.refuse(waiting.name) : STR.cancelInvite(who)}
                title={waiting ? STR.refuse(waiting.name) : STR.cancelInvite(who)}
                onClick={() =>
                  void run(
                    waiting
                      ? answer(invite, false)
                      : cloud.call('DELETE networks/:id/invites/:invite', {
                          params: { id, invite: invite.id },
                        }),
                  )
                }
              >
                <IconClose size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {question && <AccountDialog question={question} onClose={() => setQuestion(null)} />}
    </>
  );
}

/** Signing in again loads the page anew. Who was unticked before it must not come back ticked. */
const UNTICKED = 'conduit.people.unticked';
function takeUnticked(network: string): ReadonlySet<string> {
  const saved = sessionStorage.getItem(UNTICKED);
  if (!saved) return new Set();
  const { success, data } = unticked.safeParse(JSON.parse(saved));
  if (!success || data.network !== network) return new Set();
  sessionStorage.removeItem(UNTICKED);
  return new Set(data.people);
}
const unticked = z.strictObject({ network: z.string(), people: z.array(z.string()) });

/** After the Cloud came back from a copy without its list of removals, the owner says who still belongs. */
function Suspended({ here }: { here: PeopleNetwork }) {
  const { cloud } = useNetworkStore();
  const all = useCloudValue(
    useCallback(
      (signal: AbortSignal) => cloud.call('GET memberships/suspended', { signal }),
      [cloud],
    ),
  );
  const [left, setLeft] = useState(() => takeUnticked(here.network.id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);
  const { me } = here.directory;
  const mine = all.value?.filter(({ person }) => person === me) ?? [];
  const id = here.network.id;
  // Of other people, the Cloud lists only those of networks the reader owns.
  const others = all.value?.filter(({ network, person }) => network === id && person !== me) ?? [];
  const chosen = others.filter(({ person }) => !left.has(person));

  function ask(
    title: string,
    body: ReactNode,
    label: string,
    run: NonNullable<AccountQuestion['confirm']>['run'],
  ) {
    setQuestion({
      title,
      body,
      confirm: {
        label,
        danger: true,
        run: async () => {
          const done = await run();
          edited();
          return done;
        },
      },
    });
  }
  const askLeave = (network: string, name: string) =>
    ask(
      NETWORK_STR.leaveTitle(name),
      <LeaveEffect network={network} />,
      NETWORK_STR.leaveAction,
      () => cloud.call('POST networks/:id/leave', { params: { id: network } }),
    );
  const askRemove = (person: string, name: string) =>
    ask(STR.removeTitle(name), STR.staysOut(name), STR.removeAction, () =>
      cloud.call('DELETE networks/:id/people/:person', { params: { id, person } }),
    );

  async function confirm() {
    setBusy(true);
    setError(null);
    const done = await cloud.call('POST networks/:id/confirm-members', {
      params: { id },
      body: { people: chosen.map(({ person }) => person) },
    });
    setBusy(false);
    edited();
    if (done.ok) return;
    // The reader owns the network, so only the age of their sign-in is left to refuse.
    if (done.error === 'no_access')
      setQuestion({
        title: STR.againTitle,
        body: STR.againEffect,
        confirm: {
          label: STR.again,
          run: () => {
            sessionStorage.setItem(UNTICKED, JSON.stringify({ network: id, people: [...left] }));
            return signInAgain({ view: 'dashboard', section: 'people' });
          },
        },
      });
    else setError(problem(done.error));
  }
  return (
    <>
      {mine.map(({ network, name, ownerName }) => (
        <p key={network} className="people__waiting">
          <bdi>{name}</bdi>
          <span>{STR.waitingFor(ownerName)}</span>
          <button
            type="button"
            className="iconbtn"
            aria-label={STR.leave(name)}
            title={STR.leave(name)}
            onClick={() => askLeave(network, name)}
          >
            <IconLeave size={14} />
          </button>
        </p>
      ))}
      {others.length > 0 && (
        <form
          className="people__suspended"
          onSubmit={(e) => {
            e.preventDefault();
            void confirm();
          }}
        >
          <p>{STR.restored}</p>
          <ul>
            {others.map(({ person, personName, role }) => (
              <li key={person}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={personName}
                    checked={!left.has(person)}
                    onChange={(e) => {
                      const next = new Set(left);
                      if (e.target.checked) next.delete(person);
                      else next.add(person);
                      setLeft(next);
                    }}
                  />
                  <PersonMark person={{ id: person, name: personName }} decorative />
                  <span className="people__who">
                    <bdi>{personName}</bdi>
                    <span>{here.roles.find((one) => one.id === role)?.name}</span>
                  </span>
                </label>
                <button
                  type="button"
                  className="iconbtn"
                  aria-label={STR.removePerson(personName)}
                  title={STR.removePerson(personName)}
                  onClick={() => askRemove(person, personName)}
                >
                  <IconClose size={14} />
                </button>
              </li>
            ))}
          </ul>
          <p className="people__error" role="alert">
            {error}
          </p>
          <button
            type="submit"
            className="btn btn--primary btn--sm"
            disabled={busy || chosen.length === 0}
          >
            {STR.confirm}
          </button>
        </form>
      )}
      {question && <AccountDialog question={question} onClose={() => setQuestion(null)} />}
    </>
  );
}
