import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { Unlink as IconUnlink } from 'lucide-react';
import { useEffect, useState } from 'react';
import { callsOn } from '../../bridge';
import { LinksReplacedDialog } from '../../pages/links-replaced';
import { LINKS_STR } from '../../pages/links-replaced-strings';
import { InviteDialog } from '../../sharing/invite-dialog';
import { useNetworkChoice } from '../../sharing/network-choice';
import { useDirectory, useNetworkStore } from '../../shell/seams';
import { installCommand } from './add-machine';

/** What the old links of this computer left behind, until each is connected or dismissed (Network core §2.8). */
export function ReplacedLinks() {
  const { origin } = useNetworkStore();
  const { network } = useNetworkChoice();
  const machines = useDirectory()?.machines;
  const [calls] = useState(() => callsOn(null).linksReplaced);
  const [notice, setNotice] = useState<LinksReplaced | null>(null);
  const [open, setOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  const ids = machines?.map(({ id }) => id).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a machine that connects leaves the notice
  useEffect(() => {
    let current = true;
    void calls.get().then((answer) => {
      if (current && answer.ok) setNotice(answer.value);
    });
    return () => {
      current = false;
    };
  }, [calls, ids]);
  if (!notice) return null;
  return (
    <div className="machines__links">
      <button
        type="button"
        className="iconbtn"
        title={LINKS_STR.title}
        aria-label={LINKS_STR.title}
        onClick={() => setOpen(true)}
      >
        <IconUnlink size={16} aria-hidden />
      </button>
      {open && (
        <LinksReplacedDialog
          notice={notice}
          command={(system) =>
            origin !== null && (system === 'linux' || system === 'darwin' || system === 'win32')
              ? installCommand(origin, system)
              : null
          }
          invite={() => setInviting(true)}
          dismiss={async (id) => {
            const answer = await calls.dismiss(id);
            if (answer.ok) setNotice(answer.value);
            return answer;
          }}
          onClose={() => setOpen(false)}
        />
      )}
      {inviting && network && (
        <InviteDialog network={network.id} onClose={() => setInviting(false)} />
      )}
    </div>
  );
}
