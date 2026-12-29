import type { CloudAnswer } from '@conduit/protocol/network/cloud-api';
import { Key as IconKey } from 'lucide-react';
import { useCallback, useState } from 'react';
import { IconWarning } from '../icons';
import { IconWorking } from '../loading/loading';
import { assert } from '../shell/passkey';
import { useNetworkStore } from '../shell/seams';
import { EntryPage, EntryWaiting, problem, useLoaded } from './entry-page';
import { ENTRY_STR } from './entry-strings';
import { SignInPage } from './sign-in';

const STR = ENTRY_STR.connect;
type Join = CloudAnswer<'GET join/:code'>;

const since = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function origin({ system, startedAt, from }: Join): string {
  const minutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
  const where = from.same
    ? STR.sameNetwork
    : from.address === 'unknown'
      ? null
      : STR.from(from.address);
  return [STR.system[system], since.format(-minutes, 'minute'), where].filter(Boolean).join(' · ');
}

/** The link an installer prints, opened on any device. */
export function ConnectPage({ code: given }: { code?: string }) {
  const [code] = useState(() => given ?? location.pathname.split('/')[2]);
  const { cloud } = useNetworkStore();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [account, join] = await Promise.all([
        cloud.call('GET account', { signal }),
        cloud.call('GET join/:code', { params: { code }, signal }),
      ]);
      if (!account.ok) return account;
      if (!join.ok) return join;
      return { ok: true as const, value: { passkeys: account.value.passkeys, join: join.value } };
    },
    [cloud, code],
  );
  const { value, error, retry } = useLoaded(load);
  const [busy, setBusy] = useState<'connect' | 'cancel' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<'connected' | 'cancelled' | null>(null);

  const own = { expired: STR.expired, limit: STR.guesses };
  if (error === 'signed_out') return <SignInPage />;
  if (!value) return <EntryWaiting error={error} retry={retry} own={own} />;
  const { join, passkeys } = value;
  const params = { code };

  async function run(which: 'connect' | 'cancel', work: () => Promise<string | null>) {
    setBusy(which);
    setFailure(null);
    setFailure(await work());
    setBusy(null);
  }
  const connect = () =>
    run('connect', async () => {
      const options = await cloud.call('POST join/:code/options', { params });
      const asked =
        options.ok && options.value
          ? await assert(options.value)
          : { ...options, value: undefined };
      const connected = asked.ok
        ? await cloud.call('POST join/:code/connect', { params, body: { assertion: asked.value } })
        : asked;
      if (!connected.ok)
        return problem(connected.error, {
          ...own,
          conflict: ENTRY_STR.continueAs.owned(join.name),
          no_access: ENTRY_STR.passkeyRefused,
        });
      setDone('connected');
      return null;
    });
  const cancel = () =>
    run('cancel', async () => {
      const refused = await cloud.call('POST join/:code/refuse', { params });
      // An expired code connects nothing either.
      if (!refused.ok && refused.error !== 'expired') return problem(refused.error, own);
      setDone('cancelled');
      return null;
    });

  if (done)
    return (
      <EntryPage
        title={done === 'connected' ? STR.connected(join.name) : STR.cancelled}
        tab="Conduit"
      >
        <div className="entry__actions">
          <a
            className={done === 'connected' ? 'btn btn--primary btn--page' : 'btn btn--page'}
            href="/"
          >
            {STR.open}
          </a>
        </div>
      </EntryPage>
    );
  return (
    <EntryPage title={STR.title(join.name)} error={failure}>
      <p className="entry__origin">{origin(join)}</p>
      <div className="entry__same">
        <span id="entry-code">{STR.code}</span>
        <output className="entry__code" aria-labelledby="entry-code">
          {code}
        </output>
      </div>
      <p className="entry__warning">
        <IconWarning size={16} />
        {STR.warning}
      </p>
      <div className="entry__actions">
        <button
          type="button"
          className="btn btn--primary btn--page"
          disabled={busy !== null}
          aria-busy={busy === 'connect' || undefined}
          onClick={() => void connect()}
        >
          {busy === 'connect' ? (
            <IconWorking />
          ) : (
            passkeys.length > 0 && <IconKey size={16} aria-hidden />
          )}
          {STR.connect}
        </button>
        <button
          type="button"
          className="btn btn--page"
          disabled={busy !== null}
          aria-busy={busy === 'cancel' || undefined}
          onClick={() => void cancel()}
        >
          {busy === 'cancel' && <IconWorking />}
          {STR.cancel}
        </button>
      </div>
    </EntryPage>
  );
}
