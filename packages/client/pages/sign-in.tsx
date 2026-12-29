import { Key as IconKey } from 'lucide-react';
import { type MouseEvent, useState } from 'react';
import { leavingToSignIn } from '../editor/kept-text';
import { IconWorking } from '../loading/loading';
import { assert, canUsePasskeys } from '../shell/passkey';
import { useNetworkStore } from '../shell/seams';
import { IconProvider } from './entry-icons';
import { EntryPage, problem } from './entry-page';
import { ENTRY_STR, type Provider } from './entry-strings';

const STR = ENTRY_STR.signIn;
const BOTH: readonly Provider[] = ['github', 'google'];

/** The addresses the Cloud sends people back to. Anything else goes to the start. */
const returnable = /^\/(?:invite|session|desktop|join)\/[\w/-]+$/;
function returnTo(): string {
  const asked = new URLSearchParams(location.search).get('return') ?? location.pathname;
  return returnable.test(asked) ? asked : '/';
}

/**
 * The page left behind may have an invite's secret in its address: Back must not find it once the
 * person has joined.
 */
export function leaveInPlace(e: MouseEvent<HTMLAnchorElement>): void {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  leavingToSignIn();
  location.replace(e.currentTarget.href);
}

/** Leaves for the provider, which sends the person back to `to`. */
export function ProviderLinks({
  only = BOTH,
  to,
}: {
  only?: readonly Provider[];
  /** One of the client's own addresses. */
  to: string;
}) {
  return only.map((provider) => (
    <a
      key={provider}
      className="btn btn--page"
      href={`/v2/auth/${provider}/start?return=${encodeURIComponent(to)}`}
      onClick={leaveInPlace}
    >
      <IconProvider provider={provider} />
      {STR.provider(provider)}
    </a>
  ));
}

const refusals = new Map<string, string>([
  ['expired', STR.expired],
  ['provider', STR.providerFailed],
  ['already-linked', STR.alreadyLinked],
  ['no_access', STR.connectStale],
  ['conflict', STR.connectTaken],
  ['signed_out', STR.connectStale],
]);
function arrival(): { prove: Provider | undefined; message: string | null } {
  const query = new URLSearchParams(location.search);
  const prove = BOTH.find((provider) => provider === query.get('prove'));
  if (prove) return { prove, message: STR.prove(prove) };
  const error = query.get('error');
  // Stopping at the provider is the person's own doing. Anything else must not look like nothing happened.
  if (!error || error === 'cancelled') return { prove, message: null };
  return { prove, message: refusals.get(error) ?? ENTRY_STR.failed };
}

export function SignInPage() {
  const { cloud } = useNetworkStore();
  const [{ prove, message }] = useState(arrival);
  // The Cloud asked for a new sign-in with a provider, and a passkey isn't one.
  const [again] = useState(() => new URLSearchParams(location.search).has('again'));
  const [error, setError] = useState(message);
  const [busy, setBusy] = useState(false);

  async function signInWithPasskey() {
    setBusy(true);
    setError(null);
    const options = await cloud.call('POST auth/passkey/options');
    const asked = options.ok ? await assert(options.value) : options;
    const done = asked.ok
      ? await cloud.call('POST auth/passkey/verify', { body: { assertion: asked.value } })
      : asked;
    if (done.ok) {
      leavingToSignIn();
      return location.replace(returnTo());
    }
    setBusy(false);
    setError(problem(done.error, { no_access: STR.passkeyFailed }));
  }
  return (
    <EntryPage title={STR.title} tab="Sign in" error={error}>
      <div className="entry__actions">
        <ProviderLinks only={prove ? [prove] : BOTH} to={returnTo()} />
        {!again && canUsePasskeys() && (
          <button
            type="button"
            className="btn btn--page"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void signInWithPasskey()}
          >
            {busy ? <IconWorking /> : <IconKey size={16} aria-hidden />}
            {STR.passkey}
          </button>
        )}
      </div>
    </EntryPage>
  );
}
