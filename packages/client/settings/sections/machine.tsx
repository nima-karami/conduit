import type { RemoteSettings } from '@conduit/workspace/contracts/machine-config';
import type { AutoResumeMode } from '@conduit/workspace/contracts/scheduler';
import type { AgentDefinition } from '@conduit/workspace/types';
import { useEffect, useState } from 'react';
import { SelectField } from '../../components/select-field';
import { Toggle } from '../../components/toggle';
import { IconWorking } from '../../loading/loading';
import { ConflictLine } from '../../source-control/conflict-line';
import { Section, SetGroup } from '../rows';
import {
  type SettingsTarget,
  useSettingsTarget,
  useSettingsTargetDetail,
} from '../settings-target';

type RemoteKey = keyof RemoteSettings;

const RESUME = [
  { value: 'on', label: 'Schedule it' },
  { value: 'ask', label: 'Ask me' },
  { value: 'off', label: 'Off' },
];

/** What this computer does with agents and terminals. */
export function LocalMachine({
  agents,
  serverConnected,
  defaultAgentMissing,
}: {
  agents: AgentDefinition[];
  serverConnected: boolean;
  defaultAgentMissing: boolean;
}) {
  const target = useSettingsTarget();
  return (
    <div className="settings-machine-page">
      <div className="settcol">
        <SetGroup title="Sessions">
          <Section
            title="Default terminal"
            hint="Used when a folder has no remembered shell"
            status={
              defaultAgentMissing
                ? 'Conduit’s background server is older. Restart it to change this.'
                : undefined
            }
          >
            <SelectField
              ariaLabel="Default terminal"
              disabled={!serverConnected || defaultAgentMissing}
              value={target.values.defaultAgentId}
              options={[
                { value: '', label: 'Ask each time' },
                ...agents.map((a) => ({ value: a.id, label: a.label })),
              ]}
              onChange={(v) => target.set('defaultAgentId', v)}
            />
          </Section>
          <Section title="Restore sessions on launch">
            <Toggle
              value={target.values.restoreSessions}
              disabled={!serverConnected}
              onChange={(v) => target.set('restoreSessions', v)}
            />
          </Section>
          <Section title="Relaunch unfinished sessions on startup">
            <Toggle
              value={target.values.autoRelaunchStale}
              disabled={!serverConnected || !target.values.restoreSessions}
              onChange={(v) => target.set('autoRelaunchStale', v)}
            />
          </Section>
        </SetGroup>
      </div>
      <div className="settcol">
        <SetGroup title="Workspace">
          <Section
            title="Track live working directory"
            hint="Files and Changes follow the directory the terminal reports (OSC escape sequences)"
          >
            <Toggle
              value={target.values.trackCwd}
              disabled={!serverConnected}
              onChange={(v) => target.set('trackCwd', v)}
            />
          </Section>
        </SetGroup>
      </div>
      {!serverConnected && (
        <p className="settools__hint">Connect to Conduit to change server settings.</p>
      )}
    </div>
  );
}

function useRemoteControls() {
  const target = useSettingsTarget();
  const disabled = (key: RemoteKey) =>
    target.state.kind !== 'ready' ||
    target.status(key) === 'saving' ||
    (key === 'autoRelaunchStale' && !target.values.restoreSessions);
  return { target, disabled };
}

/** The same rows for another machine, which also has a name to give. */
export function RemoteMachine({
  agents,
  agentsKnown,
  onDraftDirty,
}: {
  agents: readonly { id: string; label: string }[];
  agentsKnown: boolean;
  onDraftDirty(dirty: boolean): void;
}) {
  const { target, disabled } = useRemoteControls();
  const { values } = target;
  const toggle = (
    key: 'restoreSessions' | 'autoRelaunchStale' | 'trackCwd' | 'scrollbackPersistence',
    label: string,
  ) => (
    <div className="settings-remote-control">
      <Toggle
        value={values[key]}
        ariaLabel={label}
        disabled={disabled(key)}
        onChange={(value) => target.set(key, value)}
      />
      <SettingFeedback field={key} current={values[key] ? 'On' : 'Off'} />
    </div>
  );
  return (
    <>
      <div className="settcol">
        <SetGroup title="Sessions">
          <Section title="Default terminal">
            <div className="settings-remote-control">
              <SelectField
                ariaLabel="Default terminal"
                value={values.defaultAgentId}
                disabled={disabled('defaultAgentId') || !agentsKnown}
                options={[
                  { value: '', label: 'Ask each time' },
                  ...agents.map(({ id, label }) => ({ value: id, label })),
                ]}
                onChange={(value) => target.set('defaultAgentId', value)}
              />
              <SettingFeedback
                field="defaultAgentId"
                current={
                  agents.find(({ id }) => id === values.defaultAgentId)?.label ??
                  (values.defaultAgentId || 'Ask each time')
                }
              />
            </div>
          </Section>
          <Section title="Restore sessions on launch">
            {toggle('restoreSessions', 'Restore sessions on launch')}
          </Section>
          <Section title="Relaunch unfinished sessions on startup">
            {toggle('autoRelaunchStale', 'Relaunch unfinished sessions on startup')}
          </Section>
          <Section title="Save terminal scrollback">
            {toggle('scrollbackPersistence', 'Save terminal scrollback')}
          </Section>
        </SetGroup>
      </div>
      <div className="settcol">
        <SetGroup title="Workspace">
          <Section title="Track live working directory">
            {toggle('trackCwd', 'Track live working directory')}
          </Section>
          <Section title="Machine name">
            <RemoteMachineName onDirtyChange={onDraftDirty} />
          </Section>
        </SetGroup>
      </div>
    </>
  );
}

export function ResumeAfterLimit({ serverConnected }: { serverConnected: boolean }) {
  const { target, disabled } = useRemoteControls();
  const title = 'Resume automatically after a usage limit';
  const value = target.values.autoResume;
  return (
    <SetGroup title="Usage limits">
      <Section
        title={title}
        hint="When a session names a reset time, a Continue is scheduled for just after it. Ask me asks first."
      >
        <div className="settings-remote-control">
          <SelectField
            ariaLabel={title}
            value={value}
            disabled={target.machine ? disabled('autoResume') : !serverConnected}
            options={RESUME}
            onChange={(next) => target.set('autoResume', next as AutoResumeMode)}
          />
          <SettingFeedback
            field="autoResume"
            current={RESUME.find((option) => option.value === value)?.label ?? value}
          />
        </div>
      </Section>
    </SetGroup>
  );
}

function RemoteMachineName({ onDirtyChange }: { onDirtyChange(dirty: boolean): void }) {
  const target = useSettingsTarget();
  const value = target.values.networkSelfName;
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = draft !== null && draft !== value;
  const disabled = target.state.kind !== 'ready' || target.status('networkSelfName') === 'saving';
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  return (
    <div className="settings-remote-control">
      <form
        className="settings-launcher-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft === null || !dirty || disabled) return;
          target.set('networkSelfName', draft);
          setDraft(null);
        }}
      >
        <input
          aria-label="Machine name"
          className="settings-machine-input"
          value={draft ?? value}
          placeholder={target.machine?.name}
          disabled={disabled}
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
        <button type="submit" className="btn btn--sm" disabled={!dirty || disabled}>
          Save name
        </button>
      </form>
      <SettingFeedback field="networkSelfName" current={value || target.machine?.name || ''} />
    </div>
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
