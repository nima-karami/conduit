import { Key as IconKey } from 'lucide-react';
import { useEffect, useState } from 'react';
import { IconClose } from '../icons';
import { AccountDialog, type AccountQuestion } from '../pages/account-dialog';
import { ACCOUNT_STR } from '../pages/account-strings';
import { problem } from '../pages/entry-page';
import { canUsePasskeys, enroll, signInAgain } from '../shell/passkey';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { SIGN_IN_STR as STR } from './sign-in-strings';
import './passkey-offer.css';
import { IconWorking } from '../loading/loading';

const DISMISSED = 'conduit.passkey-offer.dismissed';

/** For the top of the Agents page: one line, until there is a passkey or the person dismisses it (Core §2.1). */
export function PasskeyOffer() {
  const me = useDirectory()?.me;
  if (!me || !canUsePasskeys()) return null;
  return <Offer key={me} me={me} />;
}

function Offer({ me }: { me: string }) {
  const { cloud } = useNetworkStore();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<AccountQuestion | null>(null);
  useEffect(() => {
    if (localStorage.getItem(DISMISSED) === me) return;
    const abort = new AbortController();
    void cloud.call('GET account', { signal: abort.signal }).then((account) => {
      if (!abort.signal.aborted) setOpen(account.ok && account.value.passkeys.length === 0);
    });
    return () => abort.abort();
  }, [cloud, me]);
  if (!open) return null;

  async function add() {
    setBusy(true);
    setError(null);
    const done = await enroll();
    setBusy(false);
    if (done.ok) return setOpen(false);
    if (done.error === 'cancelled') return;
    if (done.error !== 'sign_in_again')
      return setError(problem(done.error, { conflict: ACCOUNT_STR.hasPasskey }));
    setQuestion({
      title: ACCOUNT_STR.againTitle,
      confirm: {
        label: ACCOUNT_STR.again,
        run: () => signInAgain({ view: 'dashboard', section: 'agents' }),
      },
    });
  }
  function dismiss() {
    localStorage.setItem(DISMISSED, me);
    setOpen(false);
  }
  return (
    <div className="passkey-offer">
      <p role="alert">{error}</p>
      <button
        type="button"
        className="btn btn--sm passkey-offer__add"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => void add()}
      >
        {busy ? <IconWorking size={14} /> : <IconKey size={14} aria-hidden />}
        {STR.addPasskey}
      </button>
      <button
        type="button"
        className="iconbtn"
        aria-label={STR.dismiss}
        title={STR.dismiss}
        onClick={dismiss}
      >
        <IconClose size={14} />
      </button>
      {question && <AccountDialog question={question} onClose={() => setQuestion(null)} />}
    </div>
  );
}
