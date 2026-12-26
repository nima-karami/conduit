import { split } from '@conduit/workspace/contracts/machine-id';
import { Eye } from 'lucide-react';
import { useContext, useId, useRef, useState, useSyncExternalStore } from 'react';
import { useSurface } from '../motion/surfaces';
import { within } from '../sharing/access';
import { AskForAccess } from '../sharing/ask-access';
import { useRoles } from '../sharing/cloud-values';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { terminalControl } from './terminal-control';
import './terminal-view-access.css';

export function TerminalViewAccess({ sessionId }: { sessionId: string }) {
  const network = useContext(NetworkStoreContext);
  return network && <ViewAccess network={network} sessionId={sessionId} />;
}

function ViewAccess({ network, sessionId }: { network: NetworkStore; sessionId: string }) {
  const directory = useSyncExternalStore(network.subscribe, network.directory);
  const missed = useSyncExternalStore(
    terminalControl.subscribe,
    () => terminalControl.get(sessionId)?.missed ?? 0,
  );
  const [open, setOpen] = useState(false);
  const panel = useId();
  const chip = useRef<HTMLDivElement>(null);
  useSurface(chip, {
    id: `view-only:${sessionId}`,
    layer: 'menu',
    home: 'main',
    shows: open ? 'ask' : '',
  });
  const { machine, id } = split(sessionId);
  const session = directory?.sessions.find(
    (entry) => entry.machine === machine && entry.session === id,
  );
  const owner = directory?.machines.find((entry) => entry.id === machine)?.owner;
  const viewing = session?.access === 'view' && owner !== directory?.me;
  const roles = useRoles(viewing);
  if (!viewing || !machine || !directory) return null;
  const mine = directory.people.find(({ id }) => id === directory.me);
  const theirs = directory.people.find(({ id }) => id === owner);
  const together = new Set(theirs?.roles.map(({ network }) => network));
  const held =
    mine?.roles.flatMap(({ network, role }) => {
      const value = roles.value?.get(network)?.find(({ id }) => id === role);
      return together.has(network) && value ? [value] : [];
    }) ?? [];
  const mayAsk = held.some(({ maxLevel }) => within('control', maxLevel));
  const capped = held.length > 0 && !mayAsk;
  return (
    <div ref={chip} className="terminal-view-access">
      {missed > 0 && <span key={missed} className="terminal-view-access__pulse" aria-hidden />}
      <button
        type="button"
        className="iconbtn"
        title={capped ? 'View only. Your role allows viewing only.' : 'View only'}
        aria-label="View only"
        aria-expanded={mayAsk ? open : undefined}
        aria-controls={mayAsk && open ? panel : undefined}
        aria-disabled={!mayAsk || undefined}
        onClick={() => {
          if (mayAsk) setOpen(!open);
        }}
      >
        <Eye size={14} aria-hidden />
      </button>
      {mayAsk && open && (
        <div id={panel}>
          <AskForAccess
            on={{ kind: 'session', machine, session: id }}
            level="control"
            label="Ask for Control"
          />
        </div>
      )}
    </div>
  );
}
