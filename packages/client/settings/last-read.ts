import type {
  ConfigOp,
  ConfigReply,
  ConfigResult,
} from '@conduit/workspace/contracts/machine-config';
import type {
  PermissionCalls,
  PermissionReply,
  PermissionResult,
} from '@conduit/workspace/contracts/machine-permissions';
import { createLatest } from '@conduit/workspace/latest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribe } from '../bridge';

type Area = 'policy' | 'sessionRules';
type Read<A extends Area | 'native'> = Extract<ConfigResult | PermissionResult, { op: A }>;

const READ = {
  policy: { op: 'policy.get' },
  sessionRules: { op: 'sessionRules.get' },
} as const satisfies Record<Area, ConfigOp>;
const FIRST_PAUSE_MS = 1000;
const LONGEST_PAUSE_MS = 30_000;
const kept = new Map<string, ConfigResult | PermissionResult>();

/** One area of a machine's settings, read again after each change; the last one read stays offline. */
export function useLastRead<A extends Area>(
  /** Null: the machine this client runs on. */
  machineId: string | null,
  area: A,
  config: (op: ConfigOp, wanted?: () => boolean) => Promise<ConfigReply>,
  active: boolean,
) {
  const read = useCallback((wanted: () => boolean) => config(READ[area], wanted), [area, config]);
  return useMachineRead(machineId, area, read, active);
}

export function useNativeRead(
  machineId: string,
  permissions: (
    op: Parameters<PermissionCalls['permissions']>[0],
    wanted?: () => boolean,
  ) => Promise<PermissionReply>,
  active: boolean,
) {
  const read = useCallback(
    (wanted: () => boolean) => permissions({ op: 'native.get' }, wanted),
    [permissions],
  );
  return useMachineRead(machineId, 'native', read, active);
}

function useMachineRead<A extends Area | 'native'>(
  machineId: string | null,
  area: A,
  read: (wanted: () => boolean) => Promise<ConfigReply | PermissionReply>,
  active: boolean,
) {
  const key = `${area}:${machineId}`;
  const [value, setValue] = useState(() => kept.get(key) as Read<A> | undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(createLatest());
  const failures = useRef(0);
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef(active);
  live.current = active;

  const remember = useCallback(
    (next: Read<A>) => {
      if (!live.current) return;
      latest.current.ask();
      failures.current = 0;
      clearTimeout(again.current);
      kept.set(key, next);
      setValue(next);
      setProblem(null);
    },
    [key],
  );

  const reload = useCallback(async () => {
    if (!live.current) return;
    clearTimeout(again.current);
    const id = latest.current.ask();
    const wanted = () => live.current && latest.current.isLast(id);
    const reply = await read(wanted);
    if (!wanted()) return;
    if (reply.ok && reply.result.op === area) remember(reply.result as Read<A>);
    else {
      setProblem(reply.ok ? 'The machine returned an unexpected result.' : reply.message);
      if (!reply.ok && reply.error === 'peer_unreachable') return;
      const pause = Math.min(FIRST_PAUSE_MS * 2 ** failures.current, LONGEST_PAUSE_MS);
      failures.current += 1;
      again.current = setTimeout(() => void reload(), pause);
    }
  }, [area, read, remember]);

  useEffect(() => {
    if (!active) return;
    void reload();
    const unsubscribe = subscribe((event, from) => {
      if (from !== machineId) return;
      if (area === 'native') {
        if (event.type === 'permissions:changed' && event.revs.native) void reload();
      } else if (
        event.type === 'config:changed' &&
        (area === 'policy' ? event.revs.policy : event.revs.sessionRules)
      )
        void reload();
    });
    return () => {
      latest.current.ask();
      clearTimeout(again.current);
      failures.current = 0;
      unsubscribe();
    };
  }, [active, area, machineId, reload]);

  return { value, problem, remember, reload };
}
