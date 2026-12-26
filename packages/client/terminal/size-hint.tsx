import type { SizeOwnerState } from '@conduit/workspace/contracts/terminal-size';
import type { JSX } from 'react';
import { MACHINES_STR } from '../machines/machines-strings';

export function SizeHint({
  owner,
  onClaim,
}: {
  owner: SizeOwnerState;
  onClaim: () => void;
}): JSX.Element | null {
  if (owner.owner === 'you') return null;
  return (
    <div className="terminal-size-hint">
      <span role="status">
        {owner.name ? MACHINES_STR.sizedFor(owner.name) : MACHINES_STR.sizedForOther}
      </span>
      <button type="button" className="btn btn--sm" onClick={onClaim}>
        {MACHINES_STR.useThisSize}
      </button>
    </div>
  );
}
