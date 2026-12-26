import type { ConfigOp } from '@conduit/workspace/contracts/machine-config';
import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { callsOn } from '../bridge';
import type { PermissionController } from '../permissions/permissions-agents-list';
import { useLastRead } from '../settings/last-read';
import { NetworkStoreContext } from '../shell/seams';

const never = () => () => {};
const nothing = () => null;

/** This machine's own rules name other machines too, and only its Engine knows which. */
export function usePermissionMachines(
  active: boolean,
  rulesToken: string | undefined,
): readonly PermissionController[] | undefined {
  const config = useCallback((op: ConfigOp) => callsOn(null).config(op), []);
  const { value, reload } = useLastRead(null, 'sessionRules', config, active);
  // The list moves with the network, and a removed machine leaves it with its last rule.
  const store = useContext(NetworkStoreContext);
  const directory = useSyncExternalStore(store?.subscribe ?? never, store?.directory ?? nothing);
  const listed = directory?.machines.map(({ id, name }) => `${id} ${name}`).join('\n');
  const seen = useRef({ listed, rulesToken });
  useEffect(() => {
    if (seen.current.listed === listed && seen.current.rulesToken === rulesToken) return;
    seen.current = { listed, rulesToken };
    void reload();
  }, [listed, rulesToken, reload]);
  return value?.controllers;
}
