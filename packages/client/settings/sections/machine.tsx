import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { RemoteSettings } from '@conduit/workspace/contracts/machine-config';
import type { MachineChange } from '@conduit/workspace/contracts/machine-settings';
import type { AgentDefinition } from '@conduit/workspace/types';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { callsOn, subscribe } from '../../bridge';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { SelectField } from '../../components/select-field';
import { Toggle } from '../../components/toggle';
import {
  useChangeMachine,
  useMachineSettings,
} from '../../dashboard/machines/use-machine-settings';
import { readWithRecovery } from '../../host/read-recovery';
import { IconWorking } from '../../loading/loading';
import { pushToast } from '../../overlays/toast-store';
import { ConflictLine } from '../../source-control/conflict-line';
import { ItemRow, SetGroup, useSavedField } from '../rows';
import { SettingControl, type SettingGroup, type SettingRow } from '../setting-groups';
import {
  type SettingsTarget,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../settings-target';
import './machine.css';

type RemoteKey = keyof RemoteSettings;
type AgentOption = Pick<AgentDefinition, 'id' | 'label'>;
const NEW_AGENTS = 'New agents use';
const FIRST_SHELL = 'First shell found';

export function LocalMachine({
  agents,
  serverConnected,
  defaultAgentMissing,
}: {
  agents: readonly AgentOption[];
  serverConnected: boolean;
  defaultAgentMissing: boolean;
}) {
  return (
    <>
      {!serverConnected && (
        <p className="machine-settings__notice" role="status">
          Connect to Conduit to change server settings.
        </p>
      )}
      <MachineControls
        agents={agents}
        agentsKnown
        writable={serverConnected}
        defaultAgentMissing={defaultAgentMissing}
      />
    </>
  );
}

export function RemoteMachine({
  agents,
  agentsKnown,
}: {
  agents: readonly AgentOption[];
  agentsKnown: boolean;
}) {
  const { state } = useSettingsTarget();
  return (
    <MachineControls agents={agents} agentsKnown={agentsKnown} writable={state.kind === 'ready'} />
  );
}

type MachineOptions = {
  agents: readonly AgentOption[];
  agentsKnown: boolean;
  writable?: boolean;
  defaultAgentMissing?: boolean;
};

type MachineToggleKey =
  | 'restoreSessions'
  | 'autoRelaunchStale'
  | 'trackCwd'
  | 'scrollbackPersistence';

function PreferenceToggle({
  setting,
  writable,
}: {
  setting: MachineToggleKey;
  writable?: boolean;
}) {
  const target = useSettingsTarget();
  const value = target.values[setting];
  const dependent = setting === 'autoRelaunchStale' && !target.values.restoreSessions;
  return (
    <div className="settings-remote-control">
      <Toggle
        value={value}
        disabled={
          !(writable ?? target.state.kind === 'ready') ||
          target.status(setting) === 'saving' ||
          dependent
        }
        onChange={(next) => target.set(setting, next)}
      />
      <SettingFeedback field={setting} current={value ? 'On' : 'Off'} />
    </div>
  );
}

function DefaultAgent({ agents, agentsKnown, writable, defaultAgentMissing }: MachineOptions) {
  const target = useSettingsTarget();
  const { defaultAgentId } = target.values;
  const options = [
    { value: '', label: FIRST_SHELL },
    ...agents.map(({ id, label }) => ({ value: id, label })),
  ];
  const selected = options.find((option) => option.value === defaultAgentId);
  if (!selected && defaultAgentId) options.push({ value: defaultAgentId, label: defaultAgentId });
  return (
    <div className="settings-remote-control">
      <SelectField
        ariaLabel={NEW_AGENTS}
        value={defaultAgentId}
        disabled={
          !(writable ?? target.state.kind === 'ready') ||
          defaultAgentMissing ||
          !agentsKnown ||
          target.status('defaultAgentId') === 'saving'
        }
        options={options}
        onChange={(value) => target.set('defaultAgentId', value)}
      />
      <SettingFeedback field="defaultAgentId" current={selected?.label ?? defaultAgentId} />
    </div>
  );
}

export function machineGroups(
  options: MachineOptions,
  {
    allowRemoteAccess = true,
    hasStartup = true,
  }: { allowRemoteAccess?: boolean; hasStartup?: boolean } = {},
): [[SettingGroup], [SettingGroup]] {
  const toggle = (
    name: string,
    setting: MachineToggleKey,
    words: readonly string[],
  ): SettingRow => ({
    name,
    words,
    control: <PreferenceToggle setting={setting} writable={options.writable} />,
  });
  return [
    [
      {
        title: '',
        rows: [
          {
            name: 'Name',
            words: ['machine name'],
            className: 'machine-settings__name',
            control: <IdentityControl field="name" />,
          },
          allowRemoteAccess && {
            name: 'Remote access',
            control: <IdentityControl field="remoteAccess" />,
          },
          hasStartup && {
            name: 'Start with the computer',
            control: <IdentityControl field="startsWithComputer" />,
          },
        ],
      },
    ],
    [
      {
        title: 'Agents',
        rows: [
          {
            name: NEW_AGENTS,
            words: ['shell', 'default terminal'],
            status: options.defaultAgentMissing
              ? 'Conduit’s background server is older. Restart it to change this.'
              : undefined,
            control: <DefaultAgent {...options} />,
          },
          toggle('Sessions come back', 'restoreSessions', ['restore sessions on launch']),
          toggle('Relaunch unfinished agents', 'autoRelaunchStale', [
            'relaunch unfinished sessions on startup',
          ]),
          toggle('Files follow the terminal’s folder', 'trackCwd', [
            'track live working directory',
          ]),
          toggle('Keep terminal history on disk', 'scrollbackPersistence', [
            'save terminal scrollback',
          ]),
        ],
      },
    ],
  ];
}

function MachineControls(options: MachineOptions) {
  const { state } = useSettingsTarget();
  const writable = options.writable ?? state.kind === 'ready';
  const identity = useMachineIdentity(writable);
  const [[identityGroup], [agentGroup]] = machineGroups(options, {
    hasStartup: identity.hasStartup,
  });
  const renderRows = ({ rows }: SettingGroup) =>
    rows.map((row) => row && <SettingControl key={row.name} row={row} />);
  return (
    <MachineIdentityContext value={identity}>
      <div className="machine-preferences">
        <div>
          {renderRows(identityGroup)}
          {identity.feedback}
        </div>
        <div className="machine-settings__groups">
          <SetGroup title={agentGroup.title}>{renderRows(agentGroup)}</SetGroup>
          <TrustedFolders writable={writable} />
        </div>
      </div>
      {identity.dialog}
    </MachineIdentityContext>
  );
}

export const MachineIdentityContext = createContext<ReturnType<typeof useMachineIdentity> | null>(
  null,
);

function IdentityControl({ field }: { field: 'name' | 'remoteAccess' | 'startsWithComputer' }) {
  const identity = useContext(MachineIdentityContext);
  return identity?.[field] ?? null;
}

export function useMachineIdentity(writable: boolean) {
  const { machine } = useSettingsTarget();
  const machineId = machine?.machineId ?? null;
  const known = useMachineSettings([], { recoverReads: true });
  const change = useChangeMachine(known);
  const { read } = known;
  const [pending, setPending] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Dashboard may have renamed the machine from another window.
  useEffect(() => {
    if (!writable) return;
    let wanted = true;
    void read(machineId, () => wanted);
    return () => {
      wanted = false;
    };
  }, [machineId, read, writable, machine?.name]);

  const answer = known.known.get(machineId);
  const values = answer === 'failed' ? undefined : answer;
  const name = values?.name ?? machine?.name ?? 'This computer';
  const remoteAccess = values?.remoteAccess ?? machine?.remoteAccess;
  const disabled = !writable || !values || pending;
  async function save(next: MachineChange) {
    if (disabled) return false;
    setPending(true);
    try {
      return await change(machineId, next);
    } finally {
      setPending(false);
    }
  }
  async function toggle(next: MachineChange, label: string) {
    if (!(await save(next))) pushToast({ message: `Couldn’t change ${label}.`, variant: 'error' });
  }
  const savedName = useSavedField({
    value: name,
    failed: 'Couldn’t save the machine name.',
    save: (to) => save({ set: 'name', to }),
  });
  return {
    name: (
      <input
        aria-label="Name"
        className="settings-machine-input"
        {...savedName}
        readOnly={disabled}
        maxLength={64}
      />
    ),
    hasStartup: typeof values?.startsWithComputer === 'boolean',
    remoteAccess:
      machine && remoteAccess === false ? (
        <span className="machine-settings__notice">Turn on at the machine</span>
      ) : (
        <Toggle
          value={remoteAccess ?? false}
          disabled={disabled}
          onChange={(on) => {
            if (on) void toggle({ set: 'remoteAccess', to: true }, 'remote access');
            else setConfirmOff(true);
          }}
        />
      ),
    startsWithComputer: (
      <Toggle
        value={values?.startsWithComputer ?? false}
        disabled={disabled || typeof values?.startsWithComputer !== 'boolean'}
        onChange={(to) => void toggle({ set: 'startsWithComputer', to }, 'start with the computer')}
      />
    ),
    feedback: answer === 'failed' && writable && remoteAccess !== false && (
      <div className="settings-machine-state" role="status">
        <span>Couldn’t read machine settings.</span>
        <button type="button" className="btn btn--sm" onClick={() => void read(machineId)}>
          Try again
        </button>
      </div>
    ),
    dialog: confirmOff && writable && (
      <ConfirmDialog
        placement="settings"
        state={{
          title: 'Turn off remote access?',
          message: '',
          items: [
            {
              id: 'machine',
              text: machine?.name ?? 'This computer',
              detail: (
                <span className="machine-settings__access-change">
                  Reachable <span aria-hidden="true">→</span>
                  <span className="sr-only"> changes to </span>{' '}
                  <span className="machine-settings__access-next">This computer only</span>
                </span>
              ),
            },
          ],
          confirmLabel: 'Turn off',
          danger: 'outline',
          focusCancel: true,
          showClose: true,
          onConfirm: () => void toggle({ set: 'remoteAccess', to: false }, 'remote access'),
        }}
        onClose={() => setConfirmOff(false)}
      />
    ),
  };
}

function TrustedFolders({ writable }: { writable: boolean }) {
  const { machine } = useSettingsTarget();
  const machineId = machine?.machineId ?? null;
  const [folders, setFolders] = useState<string[]>([]);
  const [problem, setProblem] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const moveFocus = useRef<HTMLElement>(null);
  const reload = useCallback(async () => {
    const id = ++request.current;
    try {
      const read = () => callsOn(machineId).lsp({ type: 'lsp:trustState' });
      const state =
        machineId === null
          ? await read()
          : await readWithRecovery(
              async () => {
                try {
                  return { ok: true as const, value: await read() };
                } catch (error) {
                  if (
                    error instanceof Error &&
                    error.cause instanceof ChannelClosed &&
                    error.cause.code === 'machine_offline'
                  ) {
                    return { ok: false as const, error: error.cause.code };
                  }
                  throw error;
                }
              },
              { wanted: () => id === request.current },
            ).then((reply) => (reply.ok ? reply.value : null));
      if (id !== request.current) return;
      if (state && 'trusted' in state) {
        setFolders(state.trusted);
        setProblem(false);
      } else setProblem(true);
    } catch {
      if (id === request.current) setProblem(true);
    }
  }, [machineId]);
  useEffect(() => {
    if (!writable) return;
    const off = subscribe((event, from) => {
      if (from !== machineId || event.type !== 'lsp:trust') return;
      request.current++;
      setFolders(event.trusted);
      setProblem(false);
    });
    void reload();
    return () => {
      request.current++;
      off();
    };
  }, [machineId, reload, writable]);
  useEffect(() => {
    if (!moveFocus.current || pending) return;
    (group.current?.querySelector('button') ?? moveFocus.current).focus();
    moveFocus.current = null;
  }, [pending]);
  async function remove(path: string, trigger: HTMLButtonElement) {
    if (pending) return;
    setPending(path);
    try {
      const result = await callsOn(machineId).lsp({ type: 'lsp:trustRevoke', path });
      if (!('ok' in result) || !result.ok) throw new Error('Failed to remove trust');
      if (document.activeElement === trigger || document.activeElement === document.body) {
        moveFocus.current = trigger.closest('.machine-preferences')?.querySelector('input') ?? null;
      }
      setFolders((current) => current.filter((folder) => folder !== path));
    } catch {
      pushToast({ message: `Couldn’t remove trust for ${path}.`, variant: 'error' });
    } finally {
      setPending(null);
    }
  }
  if (!folders.length && !problem) return null;
  return (
    <SetGroup title="Trusted folders">
      <div ref={group} className="machine-settings__trusted">
        {folders.map((path) => (
          <ItemRow
            key={path}
            name={path}
            control={
              <button
                type="button"
                className="btn btn--sm"
                aria-label={`Remove ${path}`}
                aria-disabled={pending !== null || undefined}
                disabled={!writable}
                onClick={(event) => void remove(path, event.currentTarget)}
              >
                Remove
              </button>
            }
          />
        ))}
        {problem && (
          <div className="settings-machine-state" role="status">
            <span>Couldn’t read trusted folders.</span>
            <button type="button" className="btn btn--sm" onClick={() => void reload()}>
              Try again
            </button>
          </div>
        )}
      </div>
    </SetGroup>
  );
}

export function SettingFeedback({ field, current }: { field: RemoteKey; current: string }) {
  const target: SettingsTarget = useSettingsTarget();
  const { error } = useSettingsTargetDetail();
  const status = target.status(field);
  const acceptServer = target.useTheirs;
  if (!target.machine || status === 'idle') return null;
  if (status === 'saving')
    return (
      <span role="status" className="settools__hint drop-line">
        <IconWorking size={12} />
        Saving…
      </span>
    );
  return (
    <ConflictLine
      machine={target.machine.name}
      state={
        status === 'stale'
          ? {
              kind: 'stale',
              current,
              onApplyMine: () => target.applyMine(field),
              onUseTheirs: () => acceptServer(field),
            }
          : {
              kind: 'unsaved',
              message: error(field) ?? 'Try the change again.',
              onTryAgain: () => target.retry(field),
            }
      }
    />
  );
}
