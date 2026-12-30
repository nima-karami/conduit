import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import type {
  ProjectSetupRequest,
  ProjectSetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import type { ConfigOp, ConfigResult } from '@conduit/workspace/contracts/machine-config';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentSetupGroup } from '../../agent-setup/agent-setup-group';
import { AGENT_SETUP_STR } from '../../agent-setup/agent-setup-strings';
import { McpProjectEntries } from '../../agent-setup/mcp-project-entries';
import type { useAgentSetup } from '../../agent-setup/use-agent-setup';
import { callsOn, subscribe } from '../../bridge';
import { ConfirmDialog, type ConfirmState } from '../../components/confirm-dialog';
import { Toggle } from '../../components/toggle';
import { MCP_STR } from '../../messages/conduit-mcp-strings';
import { ConflictLine } from '../../source-control/conflict-line';
import { ConfigFileEditor } from '../config-file-editor';
import { Section, SetGroup } from '../rows';
import { useSettings } from '../settings';
import { type SettingsTarget, useSettingsTarget } from '../settings-target';
import { ResumeAfterLimit } from './machine';
import { ToolsOffHint } from './permissions';

type LauncherView = Extract<ConfigResult, { op: 'launchers' }>;

export function useLaunchers(
  send: SettingsTarget['config'],
  machineId: string | null,
  live: boolean,
  wanted: boolean,
) {
  const config = useRef(send);
  config.current = send;
  const [launchers, setLaunchers] = useState<LauncherView>();
  const [launcherError, setLauncherError] = useState<{ op: ConfigOp; message: string }>();
  const [busy, setBusy] = useState(false);
  const [commandLine, setCommandLine] = useState('');
  const [launcherLabel, setLauncherLabel] = useState('');
  const mounted = useRef(false);
  const launcherRequest = useRef(0);
  const load = useCallback(async (op: ConfigOp) => {
    const id = ++launcherRequest.current;
    const reply = await config.current(op);
    if (!mounted.current || launcherRequest.current !== id) return;
    if (reply.ok && reply.result.op === 'launchers') {
      setLaunchers(reply.result);
      setLauncherError(undefined);
      if (op.op === 'launchers.add') {
        setCommandLine('');
        setLauncherLabel('');
      }
    } else {
      setLauncherError({
        op,
        message: reply.ok ? 'The machine returned an unexpected result.' : reply.message,
      });
    }
    setBusy(false);
  }, []);
  const launcherBusy = useRef(busy);
  launcherBusy.current = busy;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!wanted) return;
    void load({ op: 'launchers.get' });
    return subscribe((event, from) => {
      if (
        event.type === 'config:changed' &&
        from === machineId &&
        event.revs.launchers &&
        !launcherBusy.current
      ) {
        void load({ op: 'launchers.get' });
      }
    });
  }, [wanted, load, machineId]);
  function change(op: ConfigOp) {
    if (!live || busy) return;
    launcherBusy.current = true;
    setBusy(true);
    void load(op);
  }
  return {
    launchers,
    error: launcherError,
    busy,
    change,
    commandLine,
    setCommandLine,
    launcherLabel,
    setLauncherLabel,
  };
}

export function Launchers({
  state,
  live,
}: {
  state: ReturnType<typeof useLaunchers>;
  live: boolean;
}) {
  const {
    launchers,
    busy,
    change: changeLauncher,
    commandLine,
    setCommandLine,
    launcherLabel,
    setLauncherLabel,
  } = state;
  return (
    <SetGroup title="Launchers">
      {launchers?.launchers.map(({ id, kind }) => (
        <Section key={id} title={launchers.agents.find((agent) => agent.id === id)?.label ?? id}>
          {kind === 'custom' && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={!live || busy}
              aria-label={`Remove ${launchers.agents.find((agent) => agent.id === id)?.label ?? id}`}
              onClick={() => changeLauncher({ op: 'launchers.remove', id })}
            >
              Remove
            </button>
          )}
        </Section>
      ))}
      <Section title="Add a launcher">
        <form
          className="settings-launcher-form"
          onSubmit={(event) => {
            event.preventDefault();
            changeLauncher({ op: 'launchers.add', commandLine, label: launcherLabel || null });
          }}
        >
          <input
            className="settings-machine-input"
            aria-label="Command"
            placeholder="Command"
            disabled={!live || busy}
            value={commandLine}
            onChange={(event) => setCommandLine(event.currentTarget.value)}
          />
          <input
            className="settings-machine-input"
            aria-label="Optional label"
            placeholder="Label (optional)"
            disabled={!live || busy}
            value={launcherLabel}
            onChange={(event) => setLauncherLabel(event.currentTarget.value)}
          />
          <button
            type="submit"
            className="btn btn--sm"
            disabled={!live || busy || !commandLine.trim()}
          >
            Add
          </button>
          <button
            type="button"
            className="btn btn--sm"
            disabled={!live || busy}
            onClick={() => changeLauncher({ op: 'launchers.rescan' })}
          >
            Rescan
          </button>
        </form>
      </Section>
    </SetGroup>
  );
}

export function LauncherProblem({
  machine,
  error,
  retry,
}: {
  machine: string | null;
  error: { op: ConfigOp; message: string };
  retry(op: ConfigOp): void;
}) {
  return (
    <ConflictLine
      machine={machine}
      state={{
        kind:
          error.op.op === 'launchers.get' || error.op.op === 'launchers.rescan'
            ? 'unread'
            : 'unsaved',
        message: error.message,
        onTryAgain: () => retry(error.op),
      }}
    />
  );
}

/** One answer for several places on a page that each hold something unsaved. */
export function useDraftParts(onDirty: (dirty: boolean) => void) {
  const dirty = useRef(new Set<number>());
  return useMemo(
    () =>
      [0, 1, 2].map((part) => (next: boolean) => {
        if (next) dirty.current.add(part);
        else dirty.current.delete(part);
        onDirty(dirty.current.size > 0);
      }),
    [onDirty],
  );
}

export function ProjectEntries({ machineId }: { machineId: string | null }) {
  const [projects, setProjects] = useState<ProjectSetupStatus[]>([]);
  const [dialog, setDialog] = useState<ConfirmState | null>(null);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const config = useCallback(async (op: ConfigOp) => callsOn(machineId).config(op), [machineId]);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const reply = await config({ op: 'projectSetup.get' });
      if (id === seq.current)
        setProjects(reply.ok && reply.result.op === 'projectSetup' ? reply.result.projects : []);
    } catch {
      if (id === seq.current) setError(AGENT_SETUP_STR.failed);
    }
  }, [config]);
  useEffect(() => {
    void refresh();
    const off = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs.setup) void refresh();
    });
    return () => {
      seq.current++;
      off();
    };
  }, [machineId, refresh]);

  const review = async (request: ProjectSetupRequest) => {
    setError('');
    try {
      const reply = await config({ op: 'projectSetup.plan', request });
      if (!reply.ok || reply.result.op !== 'projectSetupPlan') {
        setError(reply.ok ? AGENT_SETUP_STR.failed : reply.message);
        void refresh();
        return null;
      }
      const { id, file, permission } = reply.result.plan;
      const remove = request.action === 'remove';
      const label = remove ? MCP_STR.install.remove : MCP_STR.install.installProject;
      const yes = await new Promise<boolean>((resolve) =>
        setDialog({
          title: label,
          message: '',
          files: [
            { path: file },
            ...(permission ? [{ lead: AGENT_SETUP_STR.allows, path: permission.path }] : []),
            ...(permission?.backupPath
              ? [{ lead: AGENT_SETUP_STR.backupLead, path: permission.backupPath }]
              : []),
          ],
          confirmLabel: label,
          danger: remove,
          focusCancel: true,
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        }),
      );
      if (!yes) return null;
      const applied = await config({ op: 'projectSetup.apply', planId: id });
      void refresh();
      if (!applied.ok || applied.result.op !== 'projectSetupApplied') {
        setError(applied.ok ? AGENT_SETUP_STR.failed : applied.message);
        return null;
      }
      const result = applied.result.result;
      if (result.ok && result.permissionErrorCode && permission)
        setError(MCP_STR.install.actionFailed(permission.path, result.permissionErrorCode));
      return result;
    } catch {
      setError(AGENT_SETUP_STR.failed);
      return null;
    }
  };
  return (
    <>
      {projects.map((project) => (
        <section key={project.path} className="setgroup" aria-label={project.path}>
          <div className="setgroup__body">
            <McpProjectEntries projectPath={project.path} status={project} onAct={review} />
          </div>
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
      {dialog && <ConfirmDialog state={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

/** This computer's page: what starts an agent here, and whether it can reach Conduit. */
export function LocalAgents({
  agentSetup,
  focusCli,
  onFocusCliSpent,
  serverConnected,
  onDraftDirty,
}: {
  agentSetup: ReturnType<typeof useAgentSetup>;
  focusCli?: AgentCli;
  onFocusCliSpent(): void;
  serverConnected: boolean;
  onDraftDirty(dirty: boolean): void;
}) {
  const target = useSettingsTarget();
  const launcherState = useLaunchers(target.config, null, true, true);
  const [agentsDirty, limitsDirty] = useDraftParts(onDraftDirty);
  return (
    <div className="settings-machine-page">
      <ToolsOffHint serverConnected={serverConnected} />
      <AgentSetupGroup
        setup={agentSetup}
        connected={serverConnected}
        focusCli={focusCli}
        spendFocus={onFocusCliSpent}
      />
      {serverConnected && <ProjectEntries machineId={null} />}
      <ConfigFileEditor file="agents" target={target} onDirtyChange={agentsDirty} />
      <Launchers state={launcherState} live />
      {launcherState.error && (
        <LauncherProblem machine={null} error={launcherState.error} retry={launcherState.change} />
      )}
      <ConfigFileEditor file="limits" target={target} onDirtyChange={limitsDirty} />
      <ResumeAfterLimit serverConnected={serverConnected} />
      <SetupSuggestions />
    </div>
  );
}

export function SetupSuggestions() {
  const { settings, update } = useSettings();
  const S = MCP_STR.install;
  return (
    <SetGroup title={S.suggestTitle}>
      <Section title={S.suggestToggle} hint={S.suggestDesc}>
        <Toggle
          value={settings.mcpInstallSuggest}
          // Turning suggestions back on forgets every "Don't suggest again" (spec §3.6).
          onChange={(v) =>
            update(
              v
                ? { mcpInstallSuggest: true, mcpInstallPromptDismissed: {} }
                : { mcpInstallSuggest: false },
            )
          }
        />
      </Section>
    </SetGroup>
  );
}
