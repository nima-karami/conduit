import { useCallback, useState } from 'react';
import { IconWorking } from '../loading/loading';
import { assert } from '../shell/passkey';
import { useNetworkStore } from '../shell/seams';
import { IconProvider } from './entry-icons';
import { EntryPage, EntryWaiting, problem, useLoaded } from './entry-page';
import { ENTRY_STR } from './entry-strings';
import { SignInPage } from './sign-in';

const STR = ENTRY_STR.continueAs;

/** Desktop's sign-in, in the browser: whose account, and the way back into Desktop. */
export function ContinuePage({ id: given }: { id?: string }) {
  const [id] = useState(() => given ?? location.pathname.split('/')[2]);
  const { cloud } = useNetworkStore();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [account, desktop] = await Promise.all([
        cloud.call('GET account', { signal }),
        cloud.call('GET desktop/:id', { params: { id }, signal }),
      ]);
      if (!account.ok) return account;
      if (!desktop.ok) return desktop;
      return { ok: true as const, value: { account: account.value, desktop: desktop.value } };
    },
    [cloud, id],
  );
  const { value, error, retry } = useLoaded(load);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [approved, setApproved] = useState<{ code: string; open: string } | null>(null);

  if (error === 'signed_out') return <SignInPage />;
  if (!value) return <EntryWaiting error={error} retry={retry} own={{ expired: STR.expired }} />;
  const { account, desktop } = value;

  async function approve() {
    setBusy(true);
    setFailure(null);
    const params = { id };
    const options = await cloud.call('POST desktop/:id/options', { params });
    const asked =
      options.ok && options.value ? await assert(options.value) : { ...options, value: undefined };
    const done = asked.ok
      ? await cloud.call('POST desktop/:id/approve', { params, body: { assertion: asked.value } })
      : asked;
    if (done.ok) {
      setApproved(done.value);
      location.assign(done.value.open);
      return;
    }
    setBusy(false);
    setFailure(
      problem(done.error, {
        expired: STR.expired,
        conflict: STR.owned(desktop.name),
        no_access: ENTRY_STR.passkeyRefused,
      }),
    );
  }

  if (approved)
    return (
      <EntryPage title={STR.openTitle} tab="Continue to Conduit">
        <div className="entry__actions">
          <a className="btn btn--primary btn--page" href={approved.open}>
            {STR.open}
          </a>
          <output className="entry__code" aria-label={STR.code}>
            {approved.code}
          </output>
        </div>
      </EntryPage>
    );
  const [provider] = account.providers;
  return (
    <EntryPage
      title={desktop.addsMachine ? STR.add(desktop.name) : STR.signIn(desktop.name)}
      tab="Continue to Conduit"
      error={failure}
    >
      <div className="entry__actions">
        <button
          type="button"
          className="btn btn--primary btn--page"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => void approve()}
        >
          {busy ? <IconWorking /> : provider && <IconProvider provider={provider} />}
          {STR.as(account.name)}
        </button>
        <a
          className="btn btn--page"
          href={`/sign-in?return=${encodeURIComponent(location.pathname)}`}
        >
          {STR.other}
        </a>
      </div>
    </EntryPage>
  );
}
