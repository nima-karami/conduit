import { qualify } from '@conduit/workspace/contracts/machine-id';
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { MenuEntry } from '../../components/context-menu';
import { removingRow } from '../../components/row-removal';
import { cliName } from '../../new-session/new-session-strings';
import { getOverlays } from '../../overlays/overlay-store';
import { pushToast } from '../../overlays/toast-store';
import { AccountDialog } from '../../pages/account-dialog';
import { useDirectory, useNavigation, useNetworkStore } from '../../shell/seams';
import { NameDialog } from '../name-dialog';
import { comesTrue } from './comes-true';
import { isOpen, type OpenMachine } from './machine-list';
import { MachineSettingsDialog } from './machine-settings';
import { MACHINES_STR } from './machines-strings';
import {
  answered,
  type KnownSettings,
  useChangeMachine,
  useMachineCalls,
} from './use-machine-settings';

const LOOK_AGAIN_MS = 5000;
/** A machine doesn't answer while it restarts. One that is silent this long isn't restarting. */
const SILENT_MS = 15 * 60_000;
const UNREACHED_MS = 60_000;
const complain = (message: string) => pushToast({ message, variant: 'error' });

/** What a person can do to a machine from here. The engine and the Cloud check every one again. */
export function useMachineActions(settings: KnownSettings) {
  const store = useNetworkStore();
  const { go, place } = useNavigation();
  const placeNow = useRef(place);
  useLayoutEffect(() => {
    placeNow.current = place;
  }, [place]);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const callsFor = useMachineCalls();
  const [updating, setUpdating] = useState<ReadonlySet<string>>(new Set());
  const following = useRef(new Set<string>());
  const change = useChangeMachine(settings);
  const [asked, setAsked] = useState<{ what: 'rename' | 'settings' | 'remove'; id: string } | null>(
    null,
  );
  const directory = useDirectory();
  const about = directory?.machines
    .filter(isOpen)
    .find(({ id, owner }) => id === asked?.id && owner === directory.me);
  if (asked && !about) setAsked(null);
  const close = () => setAsked(null);
  const isAt = (machine: string) => {
    const { current } = placeNow;
    return (
      current.view === 'dashboard' && current.section === 'machines' && current.machine === machine
    );
  };

  const offer = (machine: string) => {
    const known = settings.known.get(machine);
    // The same update would fail again.
    if (known === 'failed' || known?.updateFailed?.reason === 'repair_required') return null;
    return known?.update?.version ?? null;
  };

  /** Looks until the machine says that no update runs, and resolves to its last word. */
  async function follow(machine: string, silentMs = SILENT_MS) {
    let silentSince: number | null = null;
    while (true) {
      const now = await settings.read(machine, () => !left.current);
      if (left.current || (now !== 'failed' && !now.updating)) return now;
      silentSince = now === 'failed' ? (silentSince ?? Date.now()) : null;
      if (silentSince !== null && Date.now() - silentSince >= silentMs) return now;
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
      if (left.current) return now;
    }
  }
  /** One at a time for each machine, whoever started its update. */
  async function during<T>(machine: string, job: () => Promise<T>) {
    following.current.add(machine);
    setUpdating(new Set(following.current));
    const result = await job();
    following.current.delete(machine);
    setUpdating(new Set(following.current));
    return result;
  }

  async function update(machine: OpenMachine) {
    const version = offer(machine.id);
    if (version === null || following.current.has(machine.id)) return;
    await during(machine.id, async () => {
      const started = await answered(callsFor(machine.id).update(version));
      const now = await follow(machine.id, started.ok ? SILENT_MS : UNREACHED_MS);
      if (left.current) return;
      const failed =
        now === 'failed' ? !started.ok : now.update?.version === version && !now.updateFailed;
      if (failed) complain(MACHINES_STR.updateFailed(machine.name));
    });
  }
  const followRunning = useEffectEvent(() => {
    for (const [machine, now] of settings.known)
      if (machine !== null && now !== 'failed' && now.updating && !following.current.has(machine))
        void during(machine, () => follow(machine));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: each answer may tell of an update
  useEffect(() => followRunning(), [settings.known]);

  async function remove(machine: string) {
    removingRow(machine);
    const removed = await store.cloud.call('DELETE devices/:id', { params: { id: machine } });
    // A second try is refused when the first one worked and only its answer was lost.
    if (
      !removed.ok &&
      !(await comesTrue(store, ({ machines }) => machines.every(({ id }) => id !== machine)))
    )
      return removed;
    if (isAt(machine)) go({ view: 'dashboard', section: 'machines' });
    return { ok: true, value: undefined } as const;
  }

  const overlays: ReactNode = about && (
    <>
      {asked?.what === 'remove' && (
        <AccountDialog
          question={{
            title: MACHINES_STR.remove.title(about.name),
            body: MACHINES_STR.remove.message,
            confirm: {
              label: MACHINES_STR.remove.label,
              danger: true,
              run: () => remove(about.id),
            },
          }}
          onClose={close}
        />
      )}
      {asked?.what === 'rename' && (
        <NameDialog
          title={MACHINES_STR.renameMachine}
          action={MACHINES_STR.save}
          initial={about.name}
          onClose={close}
          onSave={async (to) =>
            (await change(about.id, { set: 'name', to }))
              ? null
              : MACHINES_STR.renameFailed(about.name)
          }
        />
      )}
      {asked?.what === 'settings' && (
        <MachineSettingsDialog
          machine={about}
          settings={settings}
          change={change}
          onClose={close}
        />
      )}
    </>
  );

  return {
    overlays,
    update,
    updateOf: (machine: string) =>
      updating.has(machine)
        ? ('running' as const)
        : offer(machine) === null
          ? null
          : ('offered' as const),
    /** What came of the last update, if it didn't install, until it is tried again. */
    notUpdated({ id, name }: Pick<OpenMachine, 'id' | 'name'>) {
      const known = settings.known.get(id);
      if (!known || known === 'failed' || !known.updateFailed || updating.has(id)) return null;
      const { version, reason } = known.updateFailed;
      return reason === 'repair_required'
        ? MACHINES_STR.repair(name)
        : MACHINES_STR.notUpdated(version);
    },
    openSettings: ({ id }: OpenMachine) => setAsked({ what: 'settings', id }),
    askRemove: ({ id }: OpenMachine) => setAsked({ what: 'remove', id }),
    /** Says so when the machine didn't take the name. */
    async rename({ id, name }: OpenMachine, to: string) {
      const changed = await change(id, { set: 'name', to });
      if (!changed) complain(MACHINES_STR.renameFailed(name));
      return changed;
    },

    async setUp(machine: OpenMachine, cli: string, step: 'install' | 'login') {
      const opened = await answered(callsFor(machine.id).setUp({ cli, step }));
      if (opened.ok) {
        const on = machine.id === store.thisMachine ? null : machine.id;
        const open = () => go({ view: 'editor', session: qualify(on, opened.value.session) });
        if (isAt(machine.id) && getOverlays().length === 0) open();
        // The directory doesn't list this terminal, so this is the only way to it.
        else
          pushToast({
            message: MACHINES_STR.setUpReady[step](cliName(cli), machine.name),
            variant: 'info',
            durationMs: 0,
            action: { label: MACHINES_STR.add.open, run: open },
          });
      } else
        complain(
          opened.error === 'not_found'
            ? MACHINES_STR.noCommand(cliName(cli))
            : MACHINES_STR.setUpFailed(machine.name),
        );
    },

    menu(machine: OpenMachine): MenuEntry[] {
      const offline = !machine.online;
      const updatable = !offline && offer(machine.id) !== null;
      return [
        {
          label: MACHINES_STR.rename,
          disabled: offline,
          title: offline ? MACHINES_STR.isOffline(machine.name) : undefined,
          onClick: () => setAsked({ what: 'rename', id: machine.id }),
        },
        ...(updatable
          ? [
              {
                label: MACHINES_STR.update,
                disabled: updating.has(machine.id),
                onClick: () => void update(machine),
              },
            ]
          : []),
        {
          label: MACHINES_STR.remove.label,
          danger: true,
          separatorBefore: true,
          onClick: () => setAsked({ what: 'remove', id: machine.id }),
        },
      ];
    },
  };
}
