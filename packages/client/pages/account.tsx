import type { Account } from '@conduit/protocol/network/cloud-api';
import { Key as IconKey } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { IconCheck, IconClose, IconPlus, IconTrash } from '../icons';
import { useMovingRows } from '../motion/moving-rows';
import { InSettingsHead } from '../settings/head-slot';
import {
  assert,
  canUsePasskeys,
  enroll,
  keepReturnPlace,
  type PasskeyResult,
  remove,
  signInAgain,
} from '../shell/passkey';
import { useNetworkStore } from '../shell/seams';
import { AccountDialog, type AccountQuestion } from './account-dialog';
import { lastUsed, passkeysAdded, ACCOUNT_STR as STR } from './account-strings';
import { IconDevice } from './entry-icons';
import { problem } from './entry-page';
import { ENTRY_STR, type Provider } from './entry-strings';
import './account.css';
import { Loading } from '../loading/loading';

const HERE = { view: 'settings', section: 'account' } as const;
const PROVIDERS: readonly Provider[] = ['github', 'google'];

const rowKeyOf = (element: HTMLElement) => element.dataset.row ?? null;

export function AccountPage({ signOut }: { signOut(): void }) {
  const { cloud } = useNetworkStore();
  const [account, setAccount] = useState<Account | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);
  const latest = useRef(0);
  const page = useRef<HTMLElement>(null);
  const removing = useMovingRows(page, null, rowKeyOf, false, 'li[data-row]');

  const load = useCallback(async () => {
    const mine = ++latest.current;
    const answer = await cloud.call('GET account');
    if (mine !== latest.current) return;
    setFailed(!answer.ok);
    setError(answer.ok ? null : problem(answer.error));
    if (answer.ok) setAccount(answer.value);
  }, [cloud]);
  useEffect(() => {
    void load();
    return () => {
      latest.current++;
    };
  }, [load]);

  const askAgain = () =>
    setQuestion({
      title: STR.againTitle,
      confirm: { label: STR.again, run: () => signInAgain(HERE) },
    });
  async function addPasskey() {
    setBusy(true);
    setError(null);
    const done = await enroll();
    setBusy(false);
    if (done.ok) await load();
    else if (done.error === 'sign_in_again') askAgain();
    else setError(problem(done.error, { conflict: STR.hasPasskey }));
  }
  const thenReload = async (work: Promise<PasskeyResult<unknown>>) => {
    const done = await work;
    if (done.ok) await load();
    return done;
  };
  const askSignOut = (device: Account['devices'][number]) =>
    setQuestion({
      title: STR.signOutDeviceTitle(device.name),
      body: STR.signOutDeviceEffect,
      confirm: {
        label: STR.signOut,
        run: () => {
          removing(device.id);
          return thenReload(cloud.call('DELETE devices/:id', { params: { id: device.id } }));
        },
      },
    });
  const askRemove = (passkey: Account['passkeys'][number], when = '') =>
    setQuestion({
      title: STR.removePasskeyTitle(passkey.name),
      body: when,
      confirm: {
        label: STR.remove,
        danger: true,
        run: async () => {
          removing(passkey.id);
          const done = await thenReload(remove(passkey.id));
          if (!done.ok && done.error === 'sign_in_again') askAgain();
          return done;
        },
      },
    });

  async function deleteAccount(): Promise<PasskeyResult<unknown>> {
    const options = await cloud.call('POST account/delete-options');
    if (!options.ok) return options;
    const asked = options.value && (await assert(options.value));
    if (asked && !asked.ok) return asked;
    const done = await cloud.call('DELETE account', {
      body: asked ? { assertion: asked.value } : {},
    });
    // Desktop is told by the Cloud. A page has only its cookie, and that is gone.
    if (done.ok && canUsePasskeys()) location.assign('/');
    return done;
  }
  function askDelete({ owned }: Account) {
    const shared = owned.filter(({ members }) => members > 1);
    const names = (shared.length ? shared : owned).map(({ name }) => name);
    if (shared.length) return setQuestion({ title: STR.deleteTitle, body: STR.handOver(names) });
    setQuestion({
      title: STR.deleteTitle,
      body: names.length ? STR.deleteEffect(names) : STR.deleteAlone,
      confirm: {
        label: STR.delete,
        icon: <IconTrash size={14} />,
        danger: true,
        run: deleteAccount,
        own: { unsupported: STR.inBrowser, no_access: ENTRY_STR.passkeyRefused },
      },
    });
  }

  const inBrowser = canUsePasskeys();
  const added = passkeysAdded(account?.passkeys ?? []);
  const passkeyNames = account?.passkeys.map(({ name }) => name) ?? [];
  const twins = new Set(passkeyNames.filter((name, at) => passkeyNames.indexOf(name) !== at));
  return (
    <section
      ref={page}
      className="account-page"
      aria-label={STR.title}
      aria-busy={!account && !failed}
    >
      <InSettingsHead>
        <button type="button" className="btn account__sign-out account__quiet" onClick={signOut}>
          {STR.signOut}
        </button>
      </InSettingsHead>
      <p className="account__error" role="alert">
        {error}
      </p>
      {failed && (
        <button type="button" className="btn account__retry" onClick={() => void load()}>
          {ENTRY_STR.retry}
        </button>
      )}
      {(account || !failed) && (
        <Loading ready={!!account} kind="settings" label={ENTRY_STR.loading} room={260}>
          {account && (
            <div className="account__columns">
              <section>
                <h2>{STR.devices}</h2>
                <ul className="account__devices">
                  {account.devices
                    // An engine is a machine: it has its own page, and leaves the network from there.
                    .filter(({ kind }) => kind === 'client')
                    .map((device) => (
                      <li key={device.id} data-row={device.id}>
                        <IconDevice browser={device.system === null} name={device.name} />
                        <span className="account__who">
                          <bdi>{device.name}</bdi>
                          {!device.current && lastUsed(device.lastSeen) && (
                            <span className="account__when">{lastUsed(device.lastSeen)}</span>
                          )}
                        </span>
                        {device.current ? (
                          <span className="account__this">{STR.thisDevice}</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--sm"
                            aria-label={STR.signOutDevice(device.name)}
                            onClick={() => askSignOut(device)}
                          >
                            {STR.signOut}
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
              </section>
              <section>
                <h2>{STR.signIn}</h2>
                <ul>
                  {PROVIDERS.map((provider) => (
                    <li key={provider}>
                      <span className="account__who">{STR.provider(provider)}</span>
                      {account.providers.includes(provider) ? (
                        <span
                          className="account__check-mark"
                          role="img"
                          aria-label={STR.connected}
                          title={STR.connected}
                        >
                          <IconCheck size={14} />
                        </span>
                      ) : (
                        inBrowser && (
                          <a
                            className="btn btn--sm account__connect"
                            aria-label={STR.connectProvider(provider)}
                            href={`/v2/auth/${provider}/start?connect=1&return=%2F`}
                            onClick={() => keepReturnPlace(HERE)}
                          >
                            {STR.connect}
                          </a>
                        )
                      )}
                    </li>
                  ))}
                  {account.passkeys.map((passkey) => (
                    <li key={passkey.id} data-row={passkey.id}>
                      <IconKey size={16} aria-hidden />
                      <span className="account__who">
                        <bdi>{passkey.name}</bdi>
                        {added.get(passkey.id) && (
                          <span className="account__when">{added.get(passkey.id)}</span>
                        )}
                      </span>
                      {inBrowser && (
                        <button
                          type="button"
                          className="iconbtn"
                          aria-label={STR.removePasskey(
                            passkey.name,
                            twins.has(passkey.name) ? added.get(passkey.id) : undefined,
                          )}
                          title={STR.removePasskey(passkey.name)}
                          onClick={() => askRemove(passkey, added.get(passkey.id))}
                        >
                          <IconClose size={14} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {inBrowser && (
                  <button
                    type="button"
                    className="btn account__add account__quiet"
                    disabled={busy}
                    onClick={() => void addPasskey()}
                  >
                    <IconPlus size={14} />
                    {STR.addPasskey}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--danger account__delete account__quiet"
                  onClick={() => askDelete(account)}
                >
                  {STR.deleteAccount}
                </button>
              </section>
            </div>
          )}
        </Loading>
      )}
      {question && (
        <AccountDialog
          key={question.title}
          question={question}
          onClose={() => setQuestion((now) => (now === question ? null : now))}
        />
      )}
    </section>
  );
}
